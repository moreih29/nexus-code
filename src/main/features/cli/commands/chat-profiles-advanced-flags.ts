import { readFile } from "node:fs/promises";
import type { CustomConnection } from "../../../../shared/agent-profiles/connection";
import { isReservedProfileEnvName } from "../../../../shared/agent-profiles/env";
import type { AdvancedSetting, ProfileEditLine } from "../../../../shared/cli/consent-copy";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { CliUsageError, type FlagSpec, type FlagValues } from "../args";
import { type CliContext, CliError } from "../context";
import { callerPath } from "../paths";

const MAX_LIMIT = 2_147_483_647;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const ADVANCED_FLAGS = {
  share: {
    type: "string",
    value: "NAME",
    description: "Share a file or folder with the default folder (repeatable)",
    repeat: true,
  },
  unshare: {
    type: "string",
    value: "NAME",
    description: "Stop sharing a file or folder (repeatable)",
    repeat: true,
  },
  "env-file": {
    type: "string",
    value: "FILE",
    description: "Set environment variables from KEY=VALUE lines in FILE or - for stdin",
  },
  "unset-env": {
    type: "string",
    value: "NAME",
    description: "Remove an environment variable (repeatable)",
    repeat: true,
  },
  "header-file": {
    type: "string",
    value: "FILE",
    description: "Custom connection: set extra headers from Name: value lines in FILE or -",
  },
  "unset-header": {
    type: "string",
    value: "NAME",
    description: "Remove an extra header (repeatable)",
    repeat: true,
  },
  "query-file": {
    type: "string",
    value: "FILE",
    description: "Codex custom connection: set query parameters from name=value lines in FILE or -",
  },
  "unset-query": {
    type: "string",
    value: "NAME",
    description: "Remove a query parameter (repeatable)",
    repeat: true,
  },
  timeout: {
    type: "string",
    value: "MS",
    description: "Claude custom connection: request timeout in ms, or auto",
  },
  "max-output-tokens": {
    type: "string",
    value: "N",
    description: "Claude custom connection: max output tokens, or auto",
  },
  "experimental-headers": {
    type: "string",
    value: "on|off",
    description: "Claude custom connection: off disables experimental headers",
  },
  retries: {
    type: "string",
    value: "N",
    description: "Codex custom connection: retry count from 0 to 100, or auto",
  },
  "stream-idle-timeout": {
    type: "string",
    value: "MS",
    description: "Codex custom connection: stream idle timeout in ms, or auto",
  },
  behavior: {
    type: "string",
    value: "ID=VALUE",
    description: "A behavior setting of settings.json or config.toml; default clears (repeatable)",
    repeat: true,
  },
} as const satisfies Record<string, FlagSpec>;

const FILE_FLAGS = ["key-file", "env-file", "header-file", "query-file"] as const;

export const CONNECTION_ONLY = [
  "header-file",
  "unset-header",
  "query-file",
  "unset-query",
  "timeout",
  "max-output-tokens",
  "experimental-headers",
  "retries",
  "stream-idle-timeout",
] as const;

export const AGENT_ONLY: Record<ChatAgent, readonly string[]> = {
  claude: ["query-file", "unset-query", "retries", "stream-idle-timeout"],
  codex: ["timeout", "max-output-tokens", "experimental-headers"],
};

export const WIDTH: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  permissionMode: {
    plan: 0,
    dontAsk: 0,
    default: 1,
    acceptEdits: 2,
    auto: 3,
    bypassPermissions: 4,
  },
  sandbox: { true: 0, false: 1 },
  approvalPolicy: { "on-request": 0, never: 1 },
  sandboxMode: { "read-only": 0, "workspace-write": 1, "danger-full-access": 2 },
  sandboxNetwork: { false: 0, true: 1 },
};

export function advancedGiven(flags: FlagValues): boolean {
  return Object.keys(ADVANCED_FLAGS).some((flag) => flags[flag] !== undefined);
}

export function checkStdin(flags: FlagValues): void {
  const fromStdin = FILE_FLAGS.filter((flag) => flags[flag] === "-");
  if (fromStdin.length > 1) {
    throw new CliUsageError(
      `Only one of --${fromStdin.join(", --")} can read stdin; give the others a FILE`,
    );
  }
}

export async function readText(ctx: CliContext, flag: string, file: string): Promise<string> {
  try {
    const text =
      file === "-"
        ? (ctx.invocation.stdin ?? "")
        : new TextDecoder("utf-8", { fatal: true }).decode(await readFile(callerPath(ctx, file)));
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    throw new CliError(`Could not read the --${flag} input as UTF-8 text`);
  }
}

function lines(text: string): { at: number; line: string }[] {
  return text
    .split("\n")
    .map((line, i) => ({ at: i + 1, line: line.trim() }))
    .filter(({ line }) => line !== "" && !line.startsWith("#"));
}

export function parseEnv(text: string): Map<string, string> {
  const env = new Map<string, string>();
  for (const { at, line } of lines(text)) {
    const eq = line.indexOf("=");
    const name = eq > 0 ? line.slice(0, eq).trim() : "";
    const value = line.slice(eq + 1);
    if (!ENV_NAME.test(name) || name.length > 128 || value.length > 4096) {
      throw new CliUsageError(
        `--env-file line ${at} is not KEY=VALUE (KEY is letters, digits and _, VALUE up to 4096 characters)`,
      );
    }
    if (isReservedProfileEnvName(name)) {
      throw new CliUsageError(`--env-file: ${name} starts with NEXUS_, which NexusCode uses`);
    }
    if (env.has(name)) throw new CliUsageError(`--env-file sets ${name} twice`);
    env.set(name, value);
  }
  return env;
}

export function parsePairs(flag: string, text: string, separator: ":" | "="): Map<string, string> {
  const pairs = new Map<string, string>();
  const shape = separator === ":" ? "Name: value" : "name=value";
  for (const { at, line } of lines(text)) {
    const cut = line.indexOf(separator);
    const name = line.slice(0, cut).trim();
    const value = line.slice(cut + 1).trim();
    let valid = cut >= 1 && name !== "" && name.length <= 128 && value.length <= 4096;
    if (valid && separator === ":") {
      try {
        new Headers([[name, value]]);
      } catch {
        valid = false;
      }
    }
    if (!valid) throw new CliUsageError(`--${flag} line ${at} is not ${shape}`);
    const same = [...pairs.keys()].some((seen) =>
      separator === ":" ? seen.toLowerCase() === name.toLowerCase() : seen === name,
    );
    if (same) throw new CliUsageError(`--${flag} sets ${name} twice`);
    pairs.set(name, value);
  }
  return pairs;
}

export function names(flag: string, values: readonly string[]): string[] {
  const out = values.map((value) => value.trim());
  for (const name of out) {
    if (!name || name.length > 128 || /[\s=:]|\p{Cc}/u.test(name)) {
      throw new CliUsageError(`--${flag} takes a name only; values go in a file`);
    }
  }
  return out;
}

export function mergePairs(
  field: "env" | "header" | "query",
  current: Readonly<Record<string, string>> | undefined,
  set: ReadonlyMap<string, string> | undefined,
  unset: readonly string[],
  flag: string,
): { next: Record<string, string> | undefined; lines: ProfileEditLine[] } {
  const next: Record<string, string> = { ...(current ?? {}) };
  const out: ProfileEditLine[] = [];
  const fold = (name: string) => (field === "header" ? name.toLowerCase() : name);
  const keyOf = (name: string) => Object.keys(next).find((key) => fold(key) === fold(name));
  const setNames = new Set([...(set?.keys() ?? [])].map(fold));
  for (const name of unset) {
    if (setNames.has(fold(name))) throw new CliUsageError(`--${flag} ${name} is also in the file`);
    const key = keyOf(name);
    if (key === undefined) throw new CliUsageError(`--${flag}: ${name} is not set`);
    delete next[key];
    out.push({ field, name: key, change: "removed" });
  }
  for (const [name, value] of set ?? []) {
    const key = keyOf(name);
    if (key === name && next[key] === value) continue;
    if (key !== undefined) delete next[key];
    next[name] = value;
    out.push({ field, name, change: key === undefined ? "added" : "changed" });
  }
  return { next: Object.keys(next).length ? next : undefined, lines: out };
}

export function limitFlag(
  flag: string,
  value: string,
  min: number,
  max: number,
): number | undefined {
  const text = value.trim();
  if (text === "auto") return undefined;
  const count = /^(0|[1-9][0-9]*)$/.test(text) ? Number(text) : Number.NaN;
  if (!(count >= min && count <= max)) {
    throw new CliUsageError(`--${flag} takes a whole number from ${min} to ${max}, or auto`);
  }
  return count;
}

export type Advanced = NonNullable<CustomConnection["advanced"]>;

export const NUMBER_FLAGS: readonly {
  flag: string;
  key: "timeoutMs" | "maxOutputTokens" | "retries" | "streamIdleTimeoutMs";
  setting: AdvancedSetting;
  min: number;
  max: number;
}[] = [
  { flag: "timeout", key: "timeoutMs", setting: "timeout", min: 1, max: MAX_LIMIT },
  {
    flag: "max-output-tokens",
    key: "maxOutputTokens",
    setting: "outputTokens",
    min: 1,
    max: MAX_LIMIT,
  },
  { flag: "retries", key: "retries", setting: "retries", min: 0, max: 100 },
  {
    flag: "stream-idle-timeout",
    key: "streamIdleTimeoutMs",
    setting: "streamTimeout",
    min: 1,
    max: MAX_LIMIT,
  },
];

export function withoutEmpty(advanced: Advanced): Advanced | undefined {
  const kept = Object.fromEntries(
    Object.entries(advanced).filter(([, value]) => value !== undefined),
  ) as Advanced;
  return Object.keys(kept).length ? kept : undefined;
}
