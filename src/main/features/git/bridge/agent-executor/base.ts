import { randomUUID } from "node:crypto";
import {
  AgentGitAskpassRequestPayloadSchema,
  AgentGitAskpassRespondParamsSchema,
  AgentGitCancelParamsSchema,
  type AgentGitRunResult,
  AgentGitRunResultSchema,
  AgentGitStreamChunkPayloadSchema,
  GIT_ASKPASS_REQUEST_EVENT,
  GIT_ASKPASS_RESPOND_METHOD,
  GIT_CANCEL_METHOD,
  GIT_RUN_METHOD,
  GIT_STREAM_CHUNK_EVENT,
  GIT_STREAM_METHOD,
} from "../../../../../shared/git/protocol";
import {
  AgentGitDetectParamsSchema,
  AgentGitDetectResultSchema,
  AgentGitInfoResultSchema,
  GIT_DETECT_METHOD,
  GIT_INFO_METHOD,
} from "../../../../../shared/git/protocol-stash";
import type { RepoInfo } from "../../../../../shared/git/types";
import { AsyncQueue } from "../../../../../shared/util/async-queue";
import { parseAgentResult } from "../../../fs/bridge/agent-provider";
import type { AgentBackedProvider } from "../../../fs/bridge/provider";
import { gitErrorFromAgent } from "../../domain/error";
import type { GitDetectOptions, GitProcessOptions, RunGitOptions, RunGitResult } from "../types";
import { createAbortError, normalizeAgentGitError, throwIfAborted } from "./queue";

import {
  type AgentGitExecutorOptions,
  callGit,
  INTERACTIVE_CALL_OPTIONS,
  isAgentGitFailure,
  normalizeEnv,
  type ProviderSource,
} from "./support";

export abstract class AgentGitExecutorBase {
  constructor(
    protected readonly source: ProviderSource,
    protected readonly options: AgentGitExecutorOptions = {},
  ) {}

  async run(options: RunGitOptions): Promise<RunGitResult> {
    const params = {
      args: [...options.args],
      cwd: options.cwd,
      env: normalizeEnv(options.env),
      interactive: options.interactive ?? false,
      stdoutCapBytes: options.stdoutCapBytes,
    };
    const runChecked = async (provider: AgentBackedProvider, runId?: string) => {
      const result = await this.callAgentRun(provider, runId ? { ...params, runId } : params);
      if (isAgentGitFailure(result)) throw gitErrorFromAgent(result, options.args);
      return result;
    };
    return params.interactive
      ? await this.withInteractiveRun(options.signal, runChecked)
      : await runChecked(this.provider());
  }

  async *stream(options: GitProcessOptions): AsyncGenerator<Buffer, void, unknown> {
    if (options.signal?.aborted) throw createAbortError();

    const streamId = randomUUID();
    const queue = new AsyncQueue<Buffer>();
    const provider = this.provider();
    const unwireAskpass = options.interactive ? this.wireAskpass(provider, streamId) : () => {};
    const unsubscribe = provider.onAgentEvent(GIT_STREAM_CHUNK_EVENT, (payload) => {
      const parsed = AgentGitStreamChunkPayloadSchema.safeParse(payload);
      if (!parsed.success || parsed.data.streamId !== streamId) return;
      queue.push(Buffer.from(parsed.data.chunk, "base64"));
    });

    let tornDown = false;
    const tearDown = (): void => {
      if (tornDown) return;
      tornDown = true;
      options.signal?.removeEventListener("abort", abort);
      unsubscribe();
      unwireAskpass();
      void provider
        .callAgentMethod(GIT_CANCEL_METHOD, AgentGitCancelParamsSchema.parse({ streamId }))
        .catch(() => {});
    };

    const complete = provider
      .callAgentMethod(
        GIT_STREAM_METHOD,
        {
          streamId,
          args: [...options.args],
          cwd: options.cwd,
          env: normalizeEnv(options.env),
          interactive: options.interactive ?? false,
          streamStderr: options.streamStderr === true ? true : undefined,
          stdoutCapBytes: options.stdoutCapBytes,
        },
        options.interactive ? INTERACTIVE_CALL_OPTIONS : undefined,
      )
      .then((result) => parseAgentResult(AgentGitRunResultSchema, result))
      .catch((error) => {
        throw normalizeAgentGitError(error, options.bin, options.args);
      })
      .finally(() => {
        queue.close();
      });
    complete.catch(() => {});

    const abort = (): void => {
      queue.fail(createAbortError());
      tearDown();
    };
    options.signal?.addEventListener("abort", abort, { once: true });

    try {
      for (;;) {
        const next = await queue.next();
        if (next.done) {
          const result = await complete;
          if (isAgentGitFailure(result)) {
            throw gitErrorFromAgent(result, options.args);
          }
          return;
        }
        yield next.value;
      }
    } finally {
      tearDown();
    }
  }

  async info(): Promise<{ binaryPath: string; binaryVersion: string } | null> {
    const result = await callGit(this.provider(), GIT_INFO_METHOD, {});
    return parseAgentResult(AgentGitInfoResultSchema, result);
  }

  async detect(options: GitDetectOptions): Promise<RepoInfo> {
    const result = await callGit(
      this.provider(),
      GIT_DETECT_METHOD,
      AgentGitDetectParamsSchema.parse({ cwd: options.cwd }),
    );
    return parseAgentResult(AgentGitDetectResultSchema, result);
  }

  protected async callAgentRun(
    provider: AgentBackedProvider,
    params: {
      readonly args: string[];
      readonly cwd: string;
      readonly env?: Record<string, string>;
      readonly interactive: boolean;
      readonly stdoutCapBytes?: number;
      readonly runId?: string;
    },
  ): Promise<AgentGitRunResult> {
    try {
      const result = await provider.callAgentMethod(
        GIT_RUN_METHOD,
        params,
        params.interactive ? INTERACTIVE_CALL_OPTIONS : undefined,
      );
      return parseAgentResult(AgentGitRunResultSchema, result);
    } catch (error) {
      throw normalizeAgentGitError(error, "git", params.args);
    }
  }

  protected async withInteractiveRun<T>(
    signal: AbortSignal | undefined,
    call: (provider: AgentBackedProvider, runId: string) => Promise<T>,
  ): Promise<T> {
    throwIfAborted(signal);
    const provider = this.provider();
    const runId = randomUUID();
    let promptDismissed = false;
    const unwireAskpass = this.wireAskpass(provider, runId, () => {
      promptDismissed = true;
    });
    let cancelled = false;
    const cancel = (): void => {
      if (cancelled) return;
      cancelled = true;
      void provider
        .callAgentMethod(GIT_CANCEL_METHOD, AgentGitCancelParamsSchema.parse({ streamId: runId }))
        .catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const result = await call(provider, runId);
      throwIfAborted(signal);
      return result;
    } catch (error) {
      cancel();
      throwIfAborted(signal);
      if (promptDismissed) throw createAbortError();
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
      unwireAskpass();
    }
  }

  protected wireAskpass(
    provider: AgentBackedProvider,
    runId: string,
    onDismiss?: () => void,
  ): () => void {
    const manager = this.options.askpassManager;
    if (!manager) return () => {};

    const opened: string[] = [];
    const unsubscribe = provider.onAgentEvent(GIT_ASKPASS_REQUEST_EVENT, (payload) => {
      const parsed = AgentGitAskpassRequestPayloadSchema.safeParse(payload);
      if (!parsed.success) return;
      if (parsed.data.runId !== undefined && parsed.data.runId !== runId) return;
      opened.push(parsed.data.requestId);
      manager.openAgentAskpassPrompt(
        {
          requestId: parsed.data.requestId,
          prompt: parsed.data.prompt,
          workspaceId: this.options.workspaceId,
        },
        async (secret) => {
          if (secret === null) onDismiss?.();
          const params = AgentGitAskpassRespondParamsSchema.parse({
            requestId: parsed.data.requestId,
            secret: secret ?? "",
            ...(secret === null ? { cancelled: true } : {}),
          });
          await provider.callAgentMethod(GIT_ASKPASS_RESPOND_METHOD, params);
        },
      );
    });
    return () => {
      unsubscribe();
      for (const requestId of opened) manager.closeAgentAskpassPrompt(requestId);
    };
  }

  protected async *streamAgentEvents<TChunk, TComplete>({
    signal,
    provider,
    streamId,
    eventName,
    methodName,
    params,
    parseEvent,
    parseComplete,
  }: {
    readonly signal?: AbortSignal;
    readonly provider: AgentBackedProvider;
    readonly streamId: string;
    readonly eventName: string;
    readonly methodName: string;
    readonly params: unknown;
    readonly parseEvent: (payload: unknown) => TChunk | null;
    readonly parseComplete: (result: unknown) => TComplete;
  }): AsyncGenerator<TChunk, TComplete, unknown> {
    throwIfAborted(signal);

    const queue = new AsyncQueue<TChunk>();
    const unsubscribe = provider.onAgentEvent(eventName, (payload) => {
      const chunk = parseEvent(payload);
      if (chunk) queue.push(chunk);
    });
    let tornDown = false;
    const tearDown = (): void => {
      if (tornDown) return;
      tornDown = true;
      signal?.removeEventListener("abort", abort);
      unsubscribe();
      void provider
        .callAgentMethod(GIT_CANCEL_METHOD, AgentGitCancelParamsSchema.parse({ streamId }))
        .catch(() => {});
    };
    const complete = callGit(provider, methodName, params)
      .then(parseComplete)
      .finally(() => {
        queue.close();
      });
    complete.catch(() => {});

    const abort = (): void => {
      queue.fail(createAbortError());
      tearDown();
    };
    signal?.addEventListener("abort", abort, { once: true });

    try {
      for (;;) {
        const next = await queue.next();
        if (next.done) return await complete;
        yield next.value;
      }
    } finally {
      tearDown();
    }
  }

  protected provider(): AgentBackedProvider {
    return typeof this.source === "function" ? this.source() : this.source;
  }
}
