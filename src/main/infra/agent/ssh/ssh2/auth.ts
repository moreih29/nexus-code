import fs from "node:fs/promises";
import net from "node:net";
import type { Duplex } from "node:stream";
import type {
  AnyAuthMethod,
  AuthenticationType,
  AuthHandlerMiddleware,
  Client,
  ConnectConfig,
  KeyboardInteractiveCallback,
  ParsedKey,
  Prompt,
} from "ssh2";
import type { SshAuthPrompt } from "../../../../../shared/ssh/auth-prompt";
import type { SshErrorCode } from "../../../../../shared/ssh/errors";
import { createSshError } from "../../pipe-support";
import { AuthCancelledError } from "../auth";
import type { SshAuthPromptHandler } from "../auth-pty";
import type { SshHostConfig } from "./config";
import type { ConnectSsh2Dependencies } from "./connect";
import {
  addHostKey,
  checkHostKey,
  hostKeyFingerprint,
  hostKeyType,
  knownHostName,
} from "./known-hosts";

const CONNECT_TIMEOUT_MS = 30_000;
const KEEPALIVE_INTERVAL_MS = 5_000;
const KEEPALIVE_COUNT_MAX = 3;
const PASSWORD_ATTEMPTS = 3;
const PASSPHRASE_ATTEMPTS = 3;

let promptSequence = 0;

export function authenticate(
  config: SshHostConfig,
  sock: Duplex | undefined,
  promptHandler: SshAuthPromptHandler | null,
  dependencies: ConnectSsh2Dependencies,
): Promise<Client> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Client: ClientClass } = require("ssh2") as typeof import("ssh2");
  const { signal } = dependencies;
  signal?.throwIfAborted();
  const client = new ClientClass();
  const timeoutMs = dependencies.connectTimeoutMs ?? config.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;

  return new Promise<Client>((resolve, reject) => {
    let settled = false;
    let hostKeyRefused: string | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let promptsOpen = 0;
    const prompts = new AbortController();

    const armTimer = (): void => {
      disarmTimer();
      timer = setTimeout(() => fail("ssh.connect-failed", "connection timed out"), timeoutMs);
      timer.unref?.();
    };
    const disarmTimer = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const ask = async (prompt: SshAuthPrompt) => {
      if (promptHandler === null) throw new Error("no prompt handler");
      promptsOpen += 1;
      disarmTimer();
      try {
        return await promptHandler(prompt, prompts.signal);
      } catch (error) {
        if (error instanceof AuthCancelledError) fail("ssh.auth-cancelled", error);
        throw error;
      } finally {
        promptsOpen -= 1;
        if (promptsOpen === 0 && !settled) armTimer();
      }
    };
    const fail = (code: SshErrorCode, cause: unknown): void => {
      if (!settled) stop(createSshError(code, cause));
    };
    const stop = (error: unknown): void => {
      if (settled) return;
      settle();
      client.end();
      reject(error);
    };
    const abort = () => stop(signal?.reason);
    const settle = (): void => {
      settled = true;
      disarmTimer();
      prompts.abort();
      signal?.removeEventListener("abort", abort);
    };

    client.once("ready", () => {
      if (settled) return;
      settle();
      resolve(client);
    });
    client.on("error", (error: Error & { level?: string }) => {
      if (hostKeyRefused !== null) fail("ssh.connect-failed", hostKeyRefused);
      else if (error.level === "client-authentication") fail("ssh.auth-failed", error);
      else fail("ssh.connect-failed", error);
    });
    client.once("close", () => fail("ssh.connect-failed", "connection closed"));

    const connectConfig: ConnectConfig = {
      host: config.hostname,
      port: config.port,
      username: config.user,
      sock,
      keepaliveInterval: KEEPALIVE_INTERVAL_MS,
      keepaliveCountMax: KEEPALIVE_COUNT_MAX,
      readyTimeout: 2 ** 31 - 1,
      hostVerifier: (key: Buffer, verify: (valid: boolean) => void) => {
        verifyHostKey(config, key, ask, promptHandler !== null).then(
          (refusal) => {
            hostKeyRefused = refusal;
            verify(refusal === null);
          },
          (error: unknown) => {
            hostKeyRefused = error instanceof Error ? error.message : String(error);
            verify(false);
          },
        );
      },
      authHandler: createAuthHandler(config, ask, promptHandler !== null),
      ...(config.forwardAgent !== null ? { agent: config.forwardAgent, agentForward: true } : {}),
    };
    armTimer();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      client.connect(connectConfig);
    } catch (error) {
      stop(error);
    }
  });
}

async function verifyHostKey(
  config: SshHostConfig,
  key: Buffer,
  ask: (prompt: SshAuthPrompt) => Promise<unknown>,
  canAsk: boolean,
): Promise<string | null> {
  const name = knownHostName(config.hostKeyAlias ?? config.hostname, config.port);
  const files = [...config.knownHostsFiles, ...config.globalKnownHostsFiles];
  const status = await checkHostKey(files, name, key);
  if (status.kind === "known") return null;
  if (status.kind === "revoked") {
    return `Host key verification failed: the key for ${name} is revoked (${status.file}:${status.line})`;
  }
  if (status.kind === "changed") {
    return `Host key verification failed: REMOTE HOST IDENTIFICATION HAS CHANGED for ${name} (${status.file}:${status.line})`;
  }
  const strict = config.strictHostKeyChecking;
  if (strict === "yes") return `Host key verification failed: no key for ${name} is known`;
  if (strict === "ask") {
    if (!canAsk) return `Host key verification failed: no key for ${name} is known`;
    const fingerprint = hostKeyFingerprint(key);
    const type = hostKeyType(key);
    try {
      await ask({
        kind: "host-key",
        promptId: nextPromptId("host-key"),
        host: config.host,
        port: config.port === 22 ? undefined : config.port,
        username: config.user,
        keyType: type,
        fingerprint,
      });
    } catch {
      return "Host key verification failed: the key was not trusted";
    }
  }
  const file = config.knownHostsFiles[0];
  if (file) await addHostKey(file, name, key, config.hashKnownHosts).catch(() => undefined);
  return null;
}

type AuthAttempt =
  | { readonly type: "none"; readonly username: string }
  | { readonly type: "agent"; readonly username: string; readonly agent: string }
  | { readonly type: "publickey"; readonly username: string; readonly key: ParsedKey }
  | { readonly type: "password"; readonly username: string; readonly password: string }
  | {
      readonly type: "keyboard-interactive";
      readonly username: string;
      readonly prompt: (
        name: string,
        instructions: string,
        lang: string,
        prompts: Prompt[],
        finish: KeyboardInteractiveCallback,
      ) => void;
    };

function methodOf(attempt: AuthAttempt): AuthenticationType {
  return attempt.type === "agent" ? "publickey" : attempt.type;
}

function createAuthHandler(
  config: SshHostConfig,
  ask: (prompt: SshAuthPrompt) => Promise<{ kind: string; value?: string }>,
  canAsk: boolean,
) {
  let methodsLeft: readonly string[] | null = null;
  let cancelled = false;
  const askOrCancel: typeof ask = async (prompt) => {
    try {
      return await ask(prompt);
    } catch (error) {
      cancelled = true;
      throw error;
    }
  };
  const attempts = authAttempts(config, askOrCancel, canAsk, () => methodsLeft);
  const stop = false as unknown as AnyAuthMethod;
  const handler: AuthHandlerMiddleware = (left, _partialSuccess, callback) => {
    if (left !== null) methodsLeft = left;
    const pull = async (): Promise<AuthAttempt | false> => {
      for (;;) {
        if (cancelled) return false;
        const next = await attempts.next();
        if (next.done || cancelled) return false;
        const allowed = methodsLeft === null || methodsLeft.includes(methodOf(next.value));
        if (allowed) return next.value;
      }
    };
    pull().then(
      (next) => callback(next === false ? stop : next),
      () => callback(stop),
    );
  };
  return handler;
}

async function* authAttempts(
  config: SshHostConfig,
  ask: (prompt: SshAuthPrompt) => Promise<{ kind: string; value?: string }>,
  canAsk: boolean,
  methodsLeft: () => readonly string[] | null,
): AsyncGenerator<AuthAttempt> {
  const username = config.user;
  const offered = (method: string): boolean => methodsLeft()?.includes(method) ?? true;
  yield { type: "none", username };

  for (const method of config.preferredAuthentications) {
    if (!offered(method)) continue;
    if (method === "publickey") {
      if (config.identityAgent !== null && !config.identitiesOnly) {
        if (await agentReachable(config.identityAgent)) {
          yield { type: "agent", username, agent: config.identityAgent };
        }
      }
      const encrypted: Buffer[] = [];
      const encryptedFiles: string[] = [];
      for (const file of config.identityFiles) {
        const data = await fs.readFile(file).catch(() => null);
        if (data === null) continue;
        const key = parsePrivateKey(data);
        if (key === "encrypted") {
          encrypted.push(data);
          encryptedFiles.push(file);
        } else if (key !== null) {
          yield { type: "publickey", username, key };
        }
      }
      if (!canAsk) continue;
      for (let index = 0; index < encrypted.length; index += 1) {
        if (!offered("publickey")) break;
        const key = await unlockKey(encrypted[index], encryptedFiles[index], config, ask);
        if (key !== null) yield { type: "publickey", username, key };
      }
    } else if (method === "keyboard-interactive" && canAsk) {
      for (let round = 0; round < PASSWORD_ATTEMPTS && offered(method); round += 1) {
        yield {
          type: "keyboard-interactive",
          username,
          prompt: (_name, _instructions, _lang, prompts, finish) => {
            answerPrompts(prompts, round > 0, config, ask).then(finish, () => finish([]));
          },
        };
      }
    } else if (method === "password" && canAsk) {
      for (let round = 0; round < PASSWORD_ATTEMPTS && offered(method); round += 1) {
        const response = await ask({
          kind: "password",
          promptId: nextPromptId("password"),
          host: config.host,
          port: config.port === 22 ? undefined : config.port,
          username,
          prompt: `${username}@${config.hostname}'s password:`,
          field: "password",
          retry: round > 0 || undefined,
        });
        yield { type: "password", username, password: response.value ?? "" };
      }
    }
  }
}

async function answerPrompts(
  prompts: Prompt[],
  retry: boolean,
  config: SshHostConfig,
  ask: (prompt: SshAuthPrompt) => Promise<{ kind: string; value?: string }>,
): Promise<string[]> {
  const answers: string[] = [];
  for (const prompt of prompts) {
    const response = await ask({
      kind: "password",
      promptId: nextPromptId("password"),
      host: config.host,
      port: config.port === 22 ? undefined : config.port,
      username: config.user,
      prompt: prompt.prompt.trim() || "Password:",
      field: "password",
      retry: (retry && answers.length === 0) || undefined,
    });
    answers.push(response.value ?? "");
  }
  return answers;
}

async function unlockKey(
  data: Buffer,
  file: string,
  config: SshHostConfig,
  ask: (prompt: SshAuthPrompt) => Promise<{ kind: string; value?: string }>,
): Promise<ParsedKey | null> {
  for (let round = 0; round < PASSPHRASE_ATTEMPTS; round += 1) {
    const response = await ask({
      kind: "password",
      promptId: nextPromptId("passphrase"),
      host: config.host,
      port: config.port === 22 ? undefined : config.port,
      username: config.user,
      prompt: `Enter passphrase for key '${file}':`,
      field: "passphrase",
      retry: round > 0 || undefined,
    });
    const key = parsePrivateKey(data, response.value ?? "");
    if (key !== null && key !== "encrypted") return key;
  }
  return null;
}

function parsePrivateKey(data: Buffer, passphrase?: string): ParsedKey | "encrypted" | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { utils } = require("ssh2") as typeof import("ssh2");
  const parsed = utils.parseKey(data, passphrase);
  if (parsed instanceof Error) {
    return /encrypted|passphrase|decrypt/i.test(parsed.message) ? "encrypted" : null;
  }
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  return key ?? null;
}

function agentReachable(agent: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(agent);
    const done = (reachable: boolean): void => {
      socket.destroy();
      resolve(reachable);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(1_000, () => done(false));
  });
}

function nextPromptId(kind: string): string {
  promptSequence += 1;
  return `ssh-auth:ssh2:${promptSequence}:${kind}`;
}
