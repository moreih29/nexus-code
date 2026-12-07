import i18next from "i18next";
import type {
  ChatCommand,
  ChatPanel,
  ChatSettings,
} from "../../../../packages/remote-protocol/src";
import type { ipcCallResult } from "../../ipc/client";
import type { AppCommand } from "../chat/app-commands";
import { CODEX_REMOTE_COMMANDS, parseCodexCommand } from "../chat/codex/commands";
import type { ChatItem, ChatModel, CommandInfo, ImageBlock, ModelInfo } from "../chat/model";
import type { CommandCard } from "../chat/store";
import type { QueuedMessage } from "../chat/transport/queue";

import type { PeerChatRef } from "./peer-composer-controller";

export function heldQueueOf(held: ChatPanel["held"]): QueuedMessage[] {
  return (held ?? []).map((item) => ({
    id: item.id,
    ...(item.status ? { status: item.status } : {}),
    ...(item.error ? { error: item.error } : {}),
    text: item.truncated ? `${item.text}…` : item.text,
    images: Array.from({ length: item.images ?? 0 }, (_, index) => ({
      mediaType: "",
      data: "",
      remote: { kind: "held" as const, id: item.id, index },
    })),
  }));
}

export async function heldImagesOf(
  call: typeof ipcCallResult,
  ref: PeerChatRef,
  id: string,
  count: number,
): Promise<ImageBlock[]> {
  const read = await Promise.all(
    Array.from({ length: count }, async (_, index): Promise<ImageBlock | null> => {
      const result = await call("remote", "peerChatImage", {
        ...ref,
        ref: { kind: "held", id, index },
      });
      return result.ok ? { mediaType: result.value.mediaType, data: result.value.data } : null;
    }),
  );
  return read.filter((image): image is ImageBlock => image !== null);
}

export function modelsOf(settings: ChatSettings): ModelInfo[] {
  return settings.options.models.map(({ id, label }) => ({
    value: id,
    displayName: label,
    ...(id === settings.model ? { supportedEffortLevels: settings.options.efforts } : {}),
  }));
}

export function withSettings(model: ChatModel, settings: ChatSettings | null): ChatModel {
  if (!settings) return model;
  return {
    ...model,
    init: { commands: [], remoteControl: false, ...model.init, models: modelsOf(settings) },
    ...(settings.model ? { model: settings.model, chosenModel: settings.model } : {}),
    ...(settings.effort ? { effort: settings.effort } : {}),
    permissionMode: settings.permissionMode,
  };
}

export function commandInfosOf(commands: readonly ChatCommand[]): CommandInfo[] {
  return commands.map((c) => ({
    name: c.name,
    description: c.description,
    ...(c.args ? { argumentHint: c.args } : {}),
  }));
}

export function commandOf(
  commands: readonly ChatCommand[],
  text: string,
  agent?: "claude" | "codex",
):
  | { kind: "command"; name: string; args?: string }
  | { kind: "set"; sets: "model" | "effort" | "permissionMode"; value?: string }
  | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const [, name, rest] = match;
  const args = rest?.trim() || undefined;
  const typed = name?.toLowerCase();
  const command =
    commands.find((c) => c.name.toLowerCase() === typed) ??
    commands.find((c) => c.aliases?.some((alias) => alias.toLowerCase() === typed));
  if (!command && agent === "codex") {
    const known = parseCodexCommand(text);
    if (known && CODEX_REMOTE_COMMANDS.has(known.name)) {
      return { kind: "command", name: known.name, ...(args ? { args } : {}) };
    }
    if (known?.name === "model" || known?.name === "effort") {
      return { kind: "set", sets: known.name, ...(args ? { value: args } : {}) };
    }
  }
  if (!command || command.runs === "send") return null;
  if (command.runs === "command") {
    return { kind: "command", name: command.name, ...(args ? { args } : {}) };
  }
  if (!command.sets) return null;
  return { kind: "set", sets: command.sets, ...(args ? { value: args } : {}) };
}

export const NO_COMMANDS: readonly AppCommand[] = [];

export interface HereCommandDeps {
  items: () => readonly ChatItem[];
  showChanges: () => Pick<CommandCard, "sections"> | undefined;
  status?: () => string;
  openUrl: (url: string) => void;
  terminal?: { run: (line: string) => void; restart?: () => void };
  exit?: () => void;
}

export function describe(agent: "claude" | "codex", name: string): string {
  return i18next.t(
    agent === "claude" ? `chat.commands.describe.${name}` : `chat.codex.commands.describe.${name}`,
  );
}

export function helpText(
  agent: "claude" | "codex",
  commands: readonly ChatCommand[],
  hereNames: readonly string[],
): string {
  const lines = [
    ...commands.filter((c) => c.runs === "command").map((c) => [c.name, c.args, c.description]),
    ...hereNames.map((name) => [name, undefined, describe(agent, name)]),
  ].map(([name, args, description]) => `- \`/${name}${args ? ` ${args}` : ""}\` — ${description}`);
  const intro = i18next.t(
    agent === "claude" ? "chat.commands.help_intro" : "chat.codex.commands.help_intro",
  );
  return `${intro}\n\n${lines.join("\n")}`;
}
