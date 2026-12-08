import {
  CONNECTION_AUTH,
  type ConnectionModel,
  type CustomConnection,
  connectionPreset,
  connectionPresetsFor,
  type ProfileConnection,
  ProfileConnectionSchema,
} from "../../../../shared/agent-profiles/connection";
import type { ProfileEditLine } from "../../../../shared/cli/consent-copy";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { CliUsageError, type FlagValues } from "../args";
import { applyModelFlags, listFlag } from "./chat-profiles-flags";

const MODEL_ID = /^[^\s\p{Cc}]+$/u;

export function arrow(from: string, to: string): string {
  return `${from} → ${to}`;
}

function quoted(text: string | undefined): string {
  return JSON.stringify(text ?? "");
}

function modelId(flag: string, value: string): string {
  const id = value.trim();
  if (!id || id.length > 256 || !MODEL_ID.test(id)) {
    throw new CliUsageError(`--${flag} takes a model ID without spaces or control characters`);
  }
  return id;
}

export function renamePairs(values: readonly string[], ids: readonly string[]): [string, string][] {
  return values.map((value) => {
    const from = ids
      .filter((id) => value.startsWith(`${id}=`))
      .sort((a, b) => b.length - a.length)[0];
    if (from === undefined) {
      throw new CliUsageError("--rename-model takes OLD=NEW with OLD one of the profile's models");
    }
    return [from, modelId("rename-model", value.slice(from.length + 1))];
  });
}

export const PATCH_FLAGS = [
  "preset",
  "base-url",
  "auth",
  "model",
  "add-model",
  "remove-model",
  "rename-model",
  "reasoning",
  "context-window",
  "label",
  "default-model",
  "light-model",
] as const;

function editedModels(current: CustomConnection, flags: FlagValues): ConnectionModel[] {
  const replace = listFlag(flags.model);
  const added = listFlag(flags["add-model"]).map((id) => modelId("add-model", id));
  const removed = listFlag(flags["remove-model"]).map((id) => id.trim());
  const renamed = renamePairs(
    listFlag(flags["rename-model"]),
    current.models.map(({ id }) => id),
  );
  if (replace.length && (added.length || removed.length || renamed.length)) {
    throw new CliUsageError(
      "Give --model to replace the list, or --add-model, --remove-model and --rename-model",
    );
  }
  if (replace.length) {
    return replace.map((value) => {
      const id = modelId("model", value);
      return current.models.find((model) => model.id === id) ?? { id };
    });
  }
  let models = current.models;
  for (const [from, to] of renamed) {
    if (models.some(({ id }) => id === to)) {
      throw new CliUsageError(`--rename-model: "${to}" is already a model of the profile`);
    }
    models = models.map((model) => (model.id === from ? { ...model, id: to } : model));
  }
  for (const id of removed) {
    if (!models.some((model) => model.id === id)) {
      throw new CliUsageError(`--remove-model: "${id}" is not a model of the profile`);
    }
    models = models.filter((model) => model.id !== id);
  }
  for (const id of added) {
    if (models.some((model) => model.id === id)) {
      throw new CliUsageError(`--add-model: "${id}" is already a model of the profile`);
    }
    models = [...models, { id }];
  }
  return models;
}

export function patchedConnection(
  agent: ChatAgent,
  current: CustomConnection,
  flags: FlagValues,
): CustomConnection {
  let { baseUrl, auth, preset } = current;
  if (flags.preset !== undefined) {
    if (flags.preset === "none") preset = undefined;
    else {
      const presets = connectionPresetsFor(agent);
      preset = presets.find((id) => id === flags.preset);
      if (!preset) {
        throw new CliUsageError(
          `--preset for ${agent} must be one of ${presets.join(", ")}, or none`,
        );
      }
      const defaults = connectionPreset(agent, preset);
      baseUrl = defaults.baseUrl;
      auth = defaults.auth;
    }
  }
  if (typeof flags["base-url"] === "string") baseUrl = flags["base-url"].trim();
  if (flags.auth !== undefined) {
    if (!CONNECTION_AUTH.some((value) => value === flags.auth)) {
      throw new CliUsageError(`--auth must be ${CONNECTION_AUTH.join(" or ")}`);
    }
    auth = flags.auth as CustomConnection["auth"];
  }
  if (agent === "codex" && (auth === "x-api-key" || flags["light-model"] !== undefined)) {
    throw new CliUsageError("--auth x-api-key and --light-model are for Claude profiles");
  }
  const listed = editedModels(current, flags);
  if (!listed.length) throw new CliUsageError("A custom connection needs at least one model");
  const { models, contextWindow: window } = applyModelFlags(
    agent,
    listed,
    flags,
    "a model of the profile",
  );
  const renames = new Map(
    renamePairs(
      listFlag(flags["rename-model"]),
      current.models.map(({ id }) => id),
    ),
  );
  const ids = models.map(({ id }) => id);
  const defaultFlag =
    typeof flags["default-model"] === "string" ? flags["default-model"].trim() : undefined;
  const defaultModel = defaultFlag ?? renames.get(current.defaultModel) ?? current.defaultModel;
  if (!ids.includes(defaultModel)) {
    throw new CliUsageError(
      defaultFlag === undefined
        ? `The default model "${current.defaultModel}" is no longer listed; give --default-model`
        : "--default-model must be one of the profile's models",
    );
  }
  const lightFlag =
    typeof flags["light-model"] === "string" ? flags["light-model"].trim() : undefined;
  const keptLight = current.lightModel && (renames.get(current.lightModel) ?? current.lightModel);
  const lightModel =
    lightFlag === "auto" && !ids.includes("auto")
      ? undefined
      : (lightFlag ?? (keptLight && ids.includes(keptLight) ? keptLight : undefined));
  if (lightModel !== undefined && !ids.includes(lightModel)) {
    throw new CliUsageError("--light-model must be one of the profile's models, or auto");
  }
  const contextWindow = window === undefined ? current.contextWindow : (window ?? undefined);
  const parsed = ProfileConnectionSchema.safeParse({
    method: "custom",
    ...(preset ? { preset } : {}),
    baseUrl,
    ...(auth ? { auth } : {}),
    models,
    defaultModel,
    ...(lightModel ? { lightModel } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(current.advanced ? { advanced: current.advanced } : {}),
  });
  if (!parsed.success || parsed.data.method !== "custom") {
    throw new CliUsageError("Give a valid API address and one to 128 valid model IDs");
  }
  return parsed.data;
}

export function connectionLines(
  agent: ChatAgent,
  before: ProfileConnection | undefined,
  after: ProfileConnection | undefined,
  renamed: ReadonlyMap<string, string> = new Map(),
): ProfileEditLine[] {
  const from = before?.method ?? "account";
  const to = after?.method ?? "account";
  const lines: ProfileEditLine[] = [];
  if (from !== to) lines.push({ field: "connection", from, to });
  if (after?.method !== "custom") return lines;
  const old = before?.method === "custom" ? before : undefined;
  const auth = (connection: CustomConnection | undefined) =>
    connection ? (agent === "codex" ? "bearer" : (connection.auth ?? "bearer")) : "";
  const pairs: [ProfileEditLine["field"], string | undefined, string | undefined][] = [
    ["address", old?.baseUrl, after.baseUrl],
    ["auth", old && auth(old), auth(after)],
    [
      "models",
      old?.models.map(({ id }) => id).join(", "),
      after.models.map(({ id }) => id).join(", "),
    ],
    ["defaultModel", old?.defaultModel, after.defaultModel],
    ["lightModel", old && (old.lightModel ?? "auto"), after.lightModel ?? "auto"],
  ];
  if (agent === "claude" || old?.contextWindow !== undefined || after.contextWindow !== undefined) {
    pairs.push([
      "context",
      old && (old.contextWindow === undefined ? "auto" : String(old.contextWindow)),
      after.contextWindow === undefined ? "auto" : String(after.contextWindow),
    ]);
  }
  for (const [field, was, now] of pairs) {
    if (was === now) continue;
    lines.push({
      field,
      value: was === undefined ? (now ?? "") : arrow(was, now ?? ""),
    } as ProfileEditLine);
  }
  if (old && old.preset !== after.preset) {
    lines.push({ field: "preset", value: arrow(old.preset ?? "none", after.preset ?? "none") });
  }
  for (const model of after.models) {
    const previous = renamed.get(model.id) ?? model.id;
    const was = old?.models.find(({ id }) => id === previous);
    const settings: [ProfileEditLine["field"], string, string][] = [
      ["context", String(was?.contextWindow ?? "auto"), String(model.contextWindow ?? "auto")],
      ["reasoning", was?.reasoning ?? "auto", model.reasoning ?? "auto"],
      ["label", quoted(was?.label), quoted(model.label)],
    ];
    for (const [field, a, b] of settings) {
      if (a === b) continue;
      lines.push({ field, value: `${model.id} ${arrow(a, b)}` } as ProfileEditLine);
    }
  }
  return lines;
}

export const NOTE_FIELDS = new Set<ProfileEditLine["field"]>([
  "behaviorShared",
  "sharedCopy",
  "sharedUnlinked",
]);
