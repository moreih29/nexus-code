import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  CONNECTION_REASONING,
  ConnectionKeyChangeSchema,
  type ConnectionModel,
  claudeReasoningModelIdSupported,
  connectionPreset,
  connectionPresetsFor,
  type ProfileConnection,
  ProfileConnectionSchema,
} from "../../../../shared/agent-profiles/connection";
import { portableProfileDir } from "../../../../shared/agent-profiles/profiles";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { expandHome } from "../../agent-profiles/local";
import { CliUsageError, type FlagValues } from "../args";
import { type CliContext, CliError } from "../context";
import { callerPath } from "../paths";

const MAX_TOKENS = 2_147_483_647;

export function listFlag(value: FlagValues[string]): string[] {
  return Array.isArray(value) ? value : [];
}

function tokens(flag: string, value: string): number | undefined {
  if (value === "auto") return undefined;
  const count = /^[1-9][0-9]*$/.test(value) ? Number(value) : Number.NaN;
  if (!(count <= MAX_TOKENS)) {
    throw new CliUsageError(
      `--${flag} TOKENS must be a whole number from 1 to ${MAX_TOKENS}, or auto`,
    );
  }
  return count;
}

function modelPairs<T>(
  flag: string,
  what: string,
  values: readonly string[],
  ids: readonly string[],
  known: string,
  parse: (value: string, id: string) => T,
): Map<string, T> {
  const pairs = new Map<string, T>();
  for (const value of values) {
    const at = value.lastIndexOf("=");
    if (at < 1) throw new CliUsageError(`--${flag} takes MODEL=${what}`);
    const id = value.slice(0, at).trim();
    if (!ids.includes(id)) throw new CliUsageError(`--${flag} MODEL must match ${known}`);
    const parsed = parse(value.slice(at + 1), id);
    if (pairs.has(id)) throw new CliUsageError(`--${flag} model IDs must be unique`);
    pairs.set(id, parsed);
  }
  return pairs;
}

function labelPairs(
  values: readonly string[],
  ids: readonly string[],
  known: string,
): Map<string, string | undefined> {
  const pairs = new Map<string, string | undefined>();
  for (const value of values) {
    const id = ids
      .filter((model) => value.startsWith(`${model}=`))
      .sort((a, b) => b.length - a.length)[0];
    if (id === undefined) {
      if (!value.includes("=")) throw new CliUsageError("--label takes MODEL=TEXT");
      throw new CliUsageError(`--label MODEL must match ${known}`);
    }
    const label = value.slice(id.length + 1).trim();
    if (label.length > 128 || /\p{Cc}/u.test(label)) {
      throw new CliUsageError("--label TEXT is at most 128 characters without control characters");
    }
    if (pairs.has(id)) throw new CliUsageError("--label model IDs must be unique");
    pairs.set(id, label || undefined);
  }
  return pairs;
}

function withModelField<K extends "label" | "contextWindow" | "reasoning">(
  model: ConnectionModel,
  key: K,
  value: ConnectionModel[K] | undefined,
): ConnectionModel {
  const next = { ...model };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

export function applyModelFlags(
  agent: ChatAgent,
  models: readonly ConnectionModel[],
  flags: FlagValues,
  known: string,
): { models: ConnectionModel[]; contextWindow: number | null | undefined } {
  const ids = models.map(({ id }) => id.trim());
  const levels: readonly string[] =
    agent === "claude" ? [...CONNECTION_REASONING, "auto"] : CONNECTION_REASONING;
  const reasoning = modelPairs(
    "reasoning",
    "LEVEL",
    listFlag(flags.reasoning),
    ids,
    known,
    (level, id) => {
      if (!levels.includes(level)) {
        throw new CliUsageError(`--reasoning LEVEL for ${agent} must be ${levels.join(", ")}`);
      }
      if (agent === "claude" && level !== "auto" && !claudeReasoningModelIdSupported(id)) {
        throw new CliUsageError(
          "Claude reasoning needs a model ID without ; , = or a trailing * (auto is allowed)",
        );
      }
      return level === "auto" ? undefined : (level as ConnectionModel["reasoning"]);
    },
  );
  const contexts = listFlag(flags["context-window"]);
  const shared = contexts.filter((value) => !value.includes("="));
  const perModel = contexts.filter((value) => value.includes("="));
  if (agent === "claude" && perModel.length) {
    throw new CliUsageError(
      "Claude uses one context window for every model: give --context-window TOKENS",
    );
  }
  if (agent === "codex" && shared.length) {
    throw new CliUsageError(
      "Codex sets a context window for each model: give --context-window MODEL=TOKENS",
    );
  }
  if (shared.length > 1) throw new CliUsageError("Give --context-window TOKENS once");
  const windows = modelPairs("context-window", "TOKENS", perModel, ids, known, (value) =>
    tokens("context-window", value),
  );
  const labels = labelPairs(listFlag(flags.label), ids, known);
  const [sharedWindow] = shared;
  return {
    models: models.map((model) => {
      const id = model.id.trim();
      let next = model;
      if (labels.has(id)) next = withModelField(next, "label", labels.get(id));
      if (windows.has(id)) next = withModelField(next, "contextWindow", windows.get(id));
      if (reasoning.has(id)) next = withModelField(next, "reasoning", reasoning.get(id));
      return next;
    }),
    contextWindow:
      sharedWindow === undefined ? undefined : (tokens("context-window", sharedWindow) ?? null),
  };
}

export function profileConnection(agent: ChatAgent, flags: FlagValues): ProfileConnection {
  const presetFlag = flags.preset;
  const address = flags["base-url"];
  const method =
    flags.method ?? (presetFlag !== undefined || address !== undefined ? "custom" : "account");
  if (method !== "account" && method !== "api-key" && method !== "custom") {
    throw new CliUsageError("--method must be account, api-key, or custom");
  }
  if (method !== "custom") {
    if (
      [
        presetFlag,
        address,
        flags.auth,
        flags.model,
        flags.reasoning,
        flags["context-window"],
        flags.label,
        flags["default-model"],
        flags["light-model"],
      ].some((value) => value !== undefined)
    ) {
      throw new CliUsageError(
        "Address, authentication header, and model flags require a custom connection",
      );
    }
    return { method };
  }
  const presets = connectionPresetsFor(agent);
  const preset = presets.find((id) => id === presetFlag);
  if (presetFlag !== undefined && !preset) {
    throw new CliUsageError(`--preset for ${agent} must be one of ${presets.join(", ")}`);
  }
  const defaults = preset ? connectionPreset(agent, preset) : undefined;
  const baseUrl = address ?? defaults?.baseUrl;
  if (!baseUrl) throw new CliUsageError("A custom connection needs --base-url or --preset");
  if (agent === "codex" && (flags.auth === "x-api-key" || flags["light-model"] !== undefined)) {
    throw new CliUsageError("--auth x-api-key and --light-model are for Claude profiles");
  }
  const { models, contextWindow } = applyModelFlags(
    agent,
    listFlag(flags.model).map((id) => ({ id })),
    flags,
    "a --model ID",
  );
  const parsed = ProfileConnectionSchema.safeParse({
    method,
    preset,
    baseUrl,
    auth: flags.auth ?? defaults?.auth ?? "bearer",
    models,
    defaultModel: flags["default-model"] ?? models[0]?.id,
    lightModel: flags["light-model"],
    ...(contextWindow ? { contextWindow } : {}),
  });
  if (!parsed.success) {
    throw new CliUsageError(
      "Give a valid API address, auth method, and one to 128 valid --model IDs",
    );
  }
  return parsed.data;
}

export function profileDir(ctx: CliContext, input: string, home: string, windows: boolean): string {
  const dir = portableProfileDir(input);
  if (!dir || /\p{Cc}/u.test(dir)) throw new CliUsageError("Give a valid folder with --dir");
  if (windows && /["<>|?*:]/.test(dir.replace(/^[a-z]:/i, ""))) {
    throw new CliUsageError(
      'Windows --dir cannot contain " < > | ? * or a colon outside the drive prefix. ' +
        "In PowerShell, omit a trailing backslash inside a quoted path.",
    );
  }
  const absolute =
    dir === "~" || dir.startsWith("~/")
      ? path.resolve(expandHome(dir, home))
      : callerPath(ctx, dir);
  const relative = path.relative(home, absolute);
  if (relative === "") return "~";
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return absolute;
  }
  return `~/${relative.split(path.sep).join("/")}`;
}

export async function readKey(ctx: CliContext, file: string): Promise<string> {
  let text: string;
  try {
    text =
      file === "-"
        ? (ctx.invocation.stdin ?? "")
        : new TextDecoder("utf-8", { fatal: true }).decode(await readFile(callerPath(ctx, file)));
  } catch {
    throw new CliError("Could not read the API key file as UTF-8 text");
  }
  const key = ConnectionKeyChangeSchema.safeParse(text);
  if (!key.success || key.data === null)
    throw new CliUsageError("Invalid API key in --key-file input");
  return key.data;
}
