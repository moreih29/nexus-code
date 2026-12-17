import fs from "node:fs/promises";
import path from "node:path";
import { connectionKeyTarget } from "../../../shared/agent-profiles/connection";
import { agentEnvValue, mergeAgentEnv, profileDirectory } from "../../../shared/agent-profiles/env";
import type { AgentProfile } from "../../../shared/agent-profiles/profiles";
import { claudeStatusOf } from "../../../shared/agent-profiles/status";
import type { SummaryError } from "../../../shared/notes/summary";
import type { AgentChannel } from "../../infra/agent/channel";
import {
  createLocalChannel,
  waitForLocalAgentShutdowns,
} from "../../infra/agent/channel/local-channel";
import { resolveLocalAgentCommand } from "../../infra/agent/local-agent-resolver";
import { claudeConnectionEnv } from "../agent-profiles/connection-launch";
import { expandHome } from "../agent-profiles/local";
import {
  claudeStructured,
  parseSummaryResult,
  type SummaryRunResult,
  summaryArgs,
} from "./summary-text";

const RUN_TIMEOUT_MS = 15 * 60_000;
const STATUS_TIMEOUT_MS = 20_000;
const RUN_DIR_PREFIX = "summary-";
const windows = process.platform === "win32";
const hostEnvKeys = new Set([
  "HOME",
  "USER",
  "LOGNAME",
  ...(windows ? ["USERNAME"] : []),
  "USERPROFILE",
  "SYSTEMROOT",
  "WINDIR",
  "APPDATA",
  "LOCALAPPDATA",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
]);
const profileEnvKeys = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);

function summaryEnv(
  profile: AgentProfile,
  cleanPath: string,
  key?: string,
): Record<string, string> {
  const host = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      hostEnvKeys.has(windows ? name.toUpperCase() : name),
    ),
  );
  const auth = Object.fromEntries(
    Object.entries(profile.env ?? {}).filter(([name]) =>
      profileEnvKeys.has(windows ? name.toUpperCase() : name),
    ),
  );
  const dir = profileDirectory(profile, windows);
  return mergeAgentEnv(windows, host, auth, claudeConnectionEnv(profile.connection, key), {
    CLAUDE_CONFIG_DIR: dir
      ? path.resolve(expandHome(dir))
      : agentEnvValue(process.env, "CLAUDE_CONFIG_DIR", windows),
    PATH: cleanPath,
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  });
}

export type RunClaudeSummary = (input: {
  runId: string;
  profile: AgentProfile;
  model?: string;
  language: string;
  question?: boolean;
  stdin: string;
  signal: AbortSignal;
}) => Promise<ReturnType<typeof parseSummaryResult>>;

export type RunClaude = (input: {
  runId: string;
  profile: AgentProfile;
  args: (apiKey: boolean) => string[];
  stdin: string;
  signal: AbortSignal;
}) => Promise<SummaryRunResult | { error: SummaryError }>;

interface LocalClaudeOptions {
  userData: string;
  connectionKey?: (id: string, target: string | undefined) => Promise<string | undefined>;
  openChannel?: (rootPath: string) => AgentChannel;
}

function withError(kind: SummaryError["kind"], message?: string) {
  return { error: { kind, message } };
}

export function localClaudeSummary(options: LocalClaudeOptions): RunClaudeSummary {
  const claude = localClaude(options);
  return async ({ runId, profile, model, language, stdin, signal, question }) => {
    const result = await claude({
      runId,
      profile,
      args: (apiKey) => summaryArgs(language, model, apiKey, question),
      stdin,
      signal,
    });
    return "error" in result ? result : parseSummaryResult(result);
  };
}

export function localClaude(options: LocalClaudeOptions): RunClaude {
  const open =
    options.openChannel ??
    ((rootPath) => createLocalChannel({ ...resolveLocalAgentCommand(), rootPath }));
  const tempRoot = prepareTempRoot(options.userData);
  void tempRoot.catch(() => {});
  return async ({ runId, profile, args, stdin, signal }) => {
    signal.throwIfAborted();
    const cwd = await fs.mkdtemp(path.join(await tempRoot, RUN_DIR_PREFIX));
    let channel: AgentChannel | undefined;
    try {
      signal.throwIfAborted();
      const key = await options.connectionKey?.(
        profile.id,
        connectionKeyTarget("claude", profile.connection),
      );
      if (profile.connection?.method === "api-key" && !key) return withError("signed-out");
      signal.throwIfAborted();
      const local = open(cwd);
      channel = local;
      const searchPath = agentEnvValue(profile.env ?? {}, "PATH", windows);
      const stopLookup = () => local.dispose();
      signal.addEventListener("abort", stopLookup, { once: true });
      const found = await local
        .call<{ path: string; envPath?: string }>("lsp.findBinary", {
          name: "claude",
          dir: cwd,
          searchPath,
          excludeAgentWrappers: true,
        })
        .finally(() => signal.removeEventListener("abort", stopLookup));
      signal.throwIfAborted();
      if (!found.path) return withError("missing");
      const env = summaryEnv(profile, found.envPath ?? "", key);
      const status = await run(channel, signal, {
        runId: `${runId}:status`,
        cwd,
        program: found.path,
        env,
        args: ["--setting-sources", "", "auth", "status", "--json"],
        stdin: "",
        timeoutMs: STATUS_TIMEOUT_MS,
      });
      if (status.canceled || status.timedOut) {
        const stopped = claudeStructured(status);
        return "error" in stopped ? stopped : withError("failed");
      }
      const auth = claudeStatusOf(status.stdout);
      if (auth?.state === "signed-out") return withError("signed-out");
      if (!auth || status.code !== 0) {
        return withError("failed", "Claude auth status gave no answer");
      }
      const apiKey =
        profile.connection?.method === "api-key" ||
        Boolean(agentEnvValue(env, "ANTHROPIC_API_KEY", windows));
      return await run(channel, signal, {
        runId,
        cwd,
        program: found.path,
        env,
        args: args(apiKey),
        stdin,
        timeoutMs: RUN_TIMEOUT_MS,
      });
    } finally {
      if (channel) {
        channel.dispose();
        await waitForLocalAgentShutdowns();
      }
      await fs.rm(cwd, { recursive: true, force: true });
    }
  };
}

async function prepareTempRoot(userData: string): Promise<string> {
  const dir = path.join(userData, "note-summary-tmp");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory()) throw new Error("The recording summary temp path is not a directory");
  if (!windows && (stat.mode & 0o777) !== 0o700) await fs.chmod(dir, 0o700);
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(RUN_DIR_PREFIX)) {
      await fs.rm(path.join(dir, entry.name), { recursive: true, force: true });
    }
  }
  return dir;
}

function run(
  channel: AgentChannel,
  signal: AbortSignal,
  params: {
    runId: string;
    cwd: string;
    program: string;
    env: Record<string, string>;
    args: string[];
    stdin: string;
    timeoutMs: number;
  },
): Promise<SummaryRunResult> {
  signal.throwIfAborted();
  const reply = channel.call<SummaryRunResult>("chat.run", params, {
    timeoutMs: params.timeoutMs + 5000,
  });
  const abort = () => {
    void channel.call<boolean>("chat.cancelRun", { runId: params.runId }, { timeoutMs: 2000 }).then(
      (found) => {
        if (!found) channel.dispose();
      },
      () => channel.dispose(),
    );
  };
  signal.addEventListener("abort", abort, { once: true });
  return reply.finally(() => signal.removeEventListener("abort", abort));
}
