import {
  BEHAVIOR_FIELDS,
  BEHAVIOR_FILE,
  type BehaviorChanges,
  type BehaviorField,
  type BehaviorFile,
  type BehaviorValue,
} from "../../../../shared/agent-profiles/behavior";
import type {
  CustomConnection,
  ProfileConnection,
} from "../../../../shared/agent-profiles/connection";
import {
  type AgentProfile,
  isDefaultProfileId,
  SHAREABLE,
  SHARED_BY_DEFAULT,
} from "../../../../shared/agent-profiles/profiles";
import type { ProfileEditLine } from "../../../../shared/cli/consent-copy";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { readBehavior } from "../../agent-profiles/behavior";
import { inspectLocalFolder, localProfileDir } from "../../agent-profiles/local";
import { CliUsageError, type FlagValues } from "../args";
import { type CliContext, CliError } from "../context";
import {
  type Advanced,
  AGENT_ONLY,
  advancedGiven,
  CONNECTION_ONLY,
  limitFlag,
  mergePairs,
  NUMBER_FLAGS,
  names,
  parseEnv,
  parsePairs,
  readText,
  WIDTH,
  withoutEmpty,
} from "./chat-profiles-advanced-flags";
import { listFlag } from "./chat-profiles-flags";

async function editedAdvanced(
  ctx: CliContext,
  connection: CustomConnection,
  flags: FlagValues,
): Promise<{ connection: CustomConnection; lines: ProfileEditLine[] }> {
  const current = connection.advanced ?? {};
  const next: Advanced = { ...current };
  const out: ProfileEditLine[] = [];
  for (const { flag, key, setting, min, max } of NUMBER_FLAGS) {
    const value = flags[flag];
    if (typeof value !== "string") continue;
    const parsed = limitFlag(flag, value, min, max);
    if (parsed === current[key]) continue;
    if (parsed === undefined) delete next[key];
    else next[key] = parsed;
    out.push({
      field: "advanced",
      setting,
      value: `${current[key] ?? "auto"} → ${parsed ?? "auto"}`,
    });
  }
  const headersFlag = flags["experimental-headers"];
  if (typeof headersFlag === "string") {
    if (headersFlag !== "on" && headersFlag !== "off") {
      throw new CliUsageError("--experimental-headers takes on or off");
    }
    const disable = headersFlag === "off";
    const disabled = current.disableExperimentalBetas ?? false;
    if (disable !== disabled) {
      next.disableExperimentalBetas = disable;
      out.push({
        field: "advanced",
        setting: "experimentalHeaders",
        from: !disabled,
        to: !disable,
      });
    }
  }
  const headerFile = flags["header-file"];
  const headers = mergePairs(
    "header",
    current.headers,
    typeof headerFile === "string"
      ? parsePairs("header-file", await readText(ctx, "header-file", headerFile), ":")
      : undefined,
    names("unset-header", listFlag(flags["unset-header"])),
    "unset-header",
  );
  const queryFile = flags["query-file"];
  const query = mergePairs(
    "query",
    current.query,
    typeof queryFile === "string"
      ? parsePairs("query-file", await readText(ctx, "query-file", queryFile), "=")
      : undefined,
    names("unset-query", listFlag(flags["unset-query"])),
    "unset-query",
  );
  next.headers = headers.next;
  next.query = query.next;
  const advanced = withoutEmpty(next);
  const edited: CustomConnection = { ...connection };
  if (advanced) edited.advanced = advanced;
  else delete edited.advanced;
  return { connection: edited, lines: [...out, ...headers.lines, ...query.lines] };
}

async function sharedLines(
  profile: AgentProfile,
  flags: FlagValues,
): Promise<{ shared?: string[]; copy?: boolean; lines: ProfileEditLine[] }> {
  const share = listFlag(flags.share).map((name) => name.trim());
  const unshare = listFlag(flags.unshare).map((name) => name.trim());
  if (!share.length && !unshare.length) return { lines: [] };
  const { agent } = profile;
  if (isDefaultProfileId(profile.id)) {
    throw new CliUsageError("The default profile uses the default folder; it shares nothing");
  }
  const allowed = SHAREABLE[agent];
  for (const name of [...share, ...unshare]) {
    if (!allowed.includes(name)) {
      throw new CliUsageError(`--share and --unshare take ${allowed.join(", ")} for ${agent}`);
    }
  }
  const both = share.find((name) => unshare.includes(name));
  if (both) throw new CliUsageError(`${both} is in both --share and --unshare`);
  const current = profile.shared ?? [...SHARED_BY_DEFAULT[agent]];
  const wanted = new Set([...current.filter((name) => !unshare.includes(name)), ...share]);
  const shared = allowed.filter((name) => wanted.has(name));
  const before = allowed.filter((name) => current.includes(name));
  if (shared.join("\n") === before.join("\n")) return { lines: [] };
  const list = (names: readonly string[]) => (names.length ? names.join(", ") : "-");
  const lines: ProfileEditLine[] = [
    { field: "shared", value: `${list(before)} → ${list(shared)}` },
  ];
  const stopped = before.filter((name) => !shared.includes(name));
  const linked: readonly string[] = stopped.length
    ? (await inspectLocalFolder(agent, localProfileDir(profile))).linked
    : [];
  const copy = stopped.includes(BEHAVIOR_FILE[agent]) && linked.includes(BEHAVIOR_FILE[agent]);
  if (copy) lines.push({ field: "sharedCopy", file: BEHAVIOR_FILE[agent] });
  const unlinked = stopped.filter((name) => name !== BEHAVIOR_FILE[agent] && linked.includes(name));
  if (unlinked.length) lines.push({ field: "sharedUnlinked", files: unlinked.join(", ") });
  return { shared, ...(copy ? { copy } : {}), lines };
}

function behaviorValue(
  field: BehaviorField,
  raw: string,
  file: BehaviorFile,
): BehaviorValue | null {
  const value = raw.trim();
  if (value === "default" || (value === "" && field.kind === "text")) return null;
  const current = file.values[field.id];
  switch (field.kind) {
    case "bool":
      if (["on", "true"].includes(value)) return true;
      if (["off", "false"].includes(value)) return false;
      throw new CliUsageError(`--behavior ${field.id} takes on, off or default`);
    case "int": {
      const count = /^(0|[1-9][0-9]*)$/.test(value) ? Number(value) : Number.NaN;
      if (!Number.isSafeInteger(count)) {
        throw new CliUsageError(`--behavior ${field.id} takes a whole number or default`);
      }
      return count;
    }
    case "text":
      if (value.length > 4096 || /\p{Cc}/u.test(value)) {
        throw new CliUsageError(`--behavior ${field.id} takes text without control characters`);
      }
      return value;
    default: {
      const options: string[] =
        field.id === "approvalPolicy"
          ? ["on-request", "never"]
          : [...(field.options ?? []), ...(field.id === "outputStyle" ? file.outputStyles : [])];
      if (typeof current === "string") options.push(current);
      const choices = [...new Set(options)].filter((option) => option !== field.fallback);
      if (value === field.fallback) return null;
      if (!choices.includes(value)) {
        throw new CliUsageError(
          `--behavior ${field.id} takes ${[...choices, "default"].join(", ")}`,
        );
      }
      return value;
    }
  }
}

function rank(field: BehaviorField, value: BehaviorValue | null): number {
  const ranks = WIDTH[field.id] ?? {};
  const effective = value ?? field.fallback;
  if (effective === undefined) return 0;
  return ranks[String(effective)] ?? 0;
}

function onPlatform(id: string, windows: boolean): boolean {
  return !(windows && id === "sandbox");
}

function locked(
  agent: ChatAgent,
  id: string,
  connection: ProfileConnection | undefined,
  windows: boolean,
): string | undefined {
  const custom = connection?.method === "custom";
  if (custom && (id === "model" || id === "codexModel")) {
    return "the custom connection's default model sets it; change it with --default-model";
  }
  if (custom && agent === "codex" && (id === "webSearch" || id === "verbosity")) {
    return "a custom connection does not use it";
  }
  if (!onPlatform(id, windows)) return "it is not available on Windows";
  return undefined;
}

export interface BehaviorEdit {
  version: string;
  changes: BehaviorChanges;
}

async function behaviorLines(
  profile: AgentProfile,
  connection: ProfileConnection | undefined,
  flags: FlagValues,
  windows: boolean,
  read: (profile: AgentProfile) => Promise<BehaviorFile>,
): Promise<{ edit?: BehaviorEdit; lines: ProfileEditLine[] }> {
  const given = listFlag(flags.behavior);
  if (!given.length) return { lines: [] };
  const { agent } = profile;
  const fields = BEHAVIOR_FIELDS.filter((field) => field.agent === agent);
  const parsed = given.map((pair) => {
    const eq = pair.indexOf("=");
    const id = eq > 0 ? pair.slice(0, eq).trim() : "";
    const field = fields.find((f) => f.id === id);
    if (!field) {
      const ids = fields.map((f) => f.id).filter((fieldId) => onPlatform(fieldId, windows));
      throw new CliUsageError(`--behavior takes ID=VALUE with ID one of ${ids.join(", ")}`);
    }
    const reason = locked(agent, id, connection, windows);
    if (reason) throw new CliUsageError(`--behavior ${id}: ${reason}`);
    return { field, raw: pair.slice(eq + 1) };
  });
  const ids = parsed.map(({ field }) => field.id);
  if (new Set(ids).size !== ids.length) throw new CliUsageError("--behavior IDs must be unique");
  const file = await read(profile);
  if (file.broken) {
    throw new CliError(
      `${file.name} of the profile cannot be read (${file.broken}); fix or open it from Settings`,
    );
  }
  const changes: BehaviorChanges = {};
  const out: ProfileEditLine[] = [];
  for (const { field, raw } of parsed) {
    if (file.unsupported.includes(field.id)) {
      throw new CliUsageError(
        `--behavior ${field.id}: ${file.name} holds a value of another kind there; edit the file`,
      );
    }
    const value = behaviorValue(field, raw, file);
    const to = value === field.fallback ? null : value;
    const from = file.values[field.id] ?? null;
    const shownFrom = from === field.fallback ? null : from;
    if (shownFrom === to) continue;
    changes[field.id] = to;
    const wider = rank(field, to) > rank(field, shownFrom);
    out.push({ field: "behavior", id: field.id, from: shownFrom, to, ...(wider ? { wider } : {}) });
  }
  if (!out.length) return { lines: [] };
  if (file.shared) out.push({ field: "behaviorShared", file: file.name });
  return { edit: { version: file.version, changes }, lines: out };
}

export interface AdvancedEdit {
  profile: AgentProfile;
  lines: ProfileEditLine[];
  behavior?: BehaviorEdit;
  copyBehaviorFile?: boolean;
}

export async function advancedEdit(
  ctx: CliContext,
  profile: AgentProfile,
  edited: AgentProfile,
  flags: FlagValues,
  {
    windows = process.platform === "win32",
    read = (p: AgentProfile) => readBehavior(p, { prepare: true }),
  }: { windows?: boolean; read?: (profile: AgentProfile) => Promise<BehaviorFile> } = {},
): Promise<AdvancedEdit> {
  if (!advancedGiven(flags)) return { profile: edited, lines: [] };
  const { agent } = profile;
  const wrongAgent = AGENT_ONLY[agent].find((flag) => flags[flag] !== undefined);
  if (wrongAgent) {
    throw new CliUsageError(
      `--${wrongAgent} is for ${agent === "claude" ? "Codex" : "Claude"} profiles`,
    );
  }
  const next: AgentProfile = { ...edited };
  const out: ProfileEditLine[] = [];
  const shared = await sharedLines(profile, flags);
  if (shared.shared) next.shared = shared.shared;
  out.push(...shared.lines);
  const envFile = flags["env-file"];
  const env = mergePairs(
    "env",
    profile.env,
    typeof envFile === "string" ? parseEnv(await readText(ctx, "env-file", envFile)) : undefined,
    names("unset-env", listFlag(flags["unset-env"])),
    "unset-env",
  );
  if (env.lines.length) {
    if (env.next) next.env = env.next;
    else delete next.env;
  }
  out.push(...env.lines);
  if (CONNECTION_ONLY.some((flag) => flags[flag] !== undefined)) {
    if (next.connection?.method !== "custom") {
      throw new CliUsageError(
        "Headers, query parameters, timeouts and retries need a custom connection",
      );
    }
    const advanced = await editedAdvanced(ctx, next.connection, flags);
    next.connection = advanced.connection;
    out.push(...advanced.lines);
  }
  if (flags.behavior !== undefined) {
    const touched = [...listFlag(flags.share), ...listFlag(flags.unshare)].map((n) => n.trim());
    if (touched.includes(BEHAVIOR_FILE[agent])) {
      throw new CliUsageError(
        `Change the sharing of ${BEHAVIOR_FILE[agent]} and its --behavior settings in two commands`,
      );
    }
  }
  const behavior = await behaviorLines(profile, next.connection, flags, windows, read);
  out.push(...behavior.lines);
  return {
    profile: next,
    lines: out,
    ...(behavior.edit ? { behavior: behavior.edit } : {}),
    ...(shared.copy ? { copyBehaviorFile: true } : {}),
  };
}
