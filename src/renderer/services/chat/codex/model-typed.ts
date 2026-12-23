import { relayedText, withoutRelayHeader } from "../../../../shared/chat/relay";
import { CODEX_COMMAND_TEXT_MAX, type CodexCommand } from "../../../../shared/types/app-state";
import { type ChatItem, TYPED_COMMAND_KEY, type UserItem } from "../model";
import { rec, str } from "../model-draft";
import { placeByTime, REST_OF_SECOND_MS } from "../notices";
import type { CodexDraft, CodexModel, Rec } from "./model";

const KEPT_COMMAND_KEY = `${TYPED_COMMAND_KEY}kept-`;

function goalText(params: Rec): string | undefined {
  const objective = str(params.objective);
  if (objective) return `/goal ${objective}`;
  if (params.status === "paused") return "/goal pause";
  return params.status === "active" ? "/goal resume" : undefined;
}

function reviewText(params: Rec): string {
  const instructions = str(rec(params.target)?.instructions);
  return instructions ? `/review ${instructions}` : "/review";
}

const TYPED: Readonly<Record<string, (params: Rec) => string | undefined>> = {
  "thread/goal/set": goalText,
  "thread/goal/clear": () => "/goal clear",
  "thread/compact/start": () => "/compact",
  "review/start": reviewText,
};

export function isTypedCommand(method: string): boolean {
  return Object.hasOwn(TYPED, method);
}

export function isTypedItem(item: ChatItem): item is UserItem {
  return item.kind === "user" && item.key.startsWith(TYPED_COMMAND_KEY);
}

function turnOf(item: ChatItem): string | undefined {
  if (item.kind === "assistant") return item.messageId;
  return item.kind === "user" ? item.turnId : undefined;
}

export function typedCommandsOf(
  { threadId, items }: CodexModel,
  isNew: (item: UserItem) => boolean,
): CodexCommand[] {
  if (!threadId) return [];
  return items.flatMap((item, i) => {
    if (!isTypedItem(item) || item.at === undefined || !isNew(item)) return [];
    const afterTurnId = items.slice(0, i).map(turnOf).findLast(Boolean);
    return [{ threadId, ...(afterTurnId ? { afterTurnId } : {}), at: item.at, text: item.text }];
  });
}

export function withKeptCommands(model: CodexModel, commands: readonly CodexCommand[]): CodexModel {
  const { history, threadId } = model;
  if (!history || history.nextCursor === undefined) return model;
  const items = [...model.items];
  for (const command of commands) {
    if (command.threadId !== threadId || items.some((item) => isShownAs(item, command))) continue;
    const index = placeOf(items, command, history.nextCursor !== null);
    if (index === undefined) continue;
    items.splice(index, 0, {
      kind: "user",
      key: `${KEPT_COMMAND_KEY}${command.at}-${command.text}`,
      text: command.from ? relayedText(command.from, command.text) : command.text,
      images: [],
      state: "taken",
      at: command.at,
    });
  }
  return items.length === model.items.length ? model : { ...model, items };
}

function cutText(text: string): string {
  return text.slice(0, CODEX_COMMAND_TEXT_MAX);
}

function isShownAs(item: ChatItem, { at, text }: Pick<CodexCommand, "at" | "text">): boolean {
  return (
    isTypedItem(item) && item.at === at && cutText(withoutRelayHeader(item.text)) === cutText(text)
  );
}

function isBefore(item: ChatItem, at: number): boolean {
  if (item.kind === "notice") return (item.at ?? 0) + REST_OF_SECOND_MS < at;
  return isTypedItem(item) && (item.at ?? 0) <= at;
}

function placeOf(
  items: readonly ChatItem[],
  { afterTurnId, at }: CodexCommand,
  hasEarlier: boolean,
): number | undefined {
  const turn = afterTurnId ? items.findLastIndex((item) => turnOf(item) === afterTurnId) : -1;
  if (turn < 0 && hasEarlier) return undefined;
  let index = turn < 0 && afterTurnId ? placeByTime(items, at) : turn + 1;
  while (index < items.length && isBefore(items[index], at)) index++;
  return index;
}

export function pushTypedCommand(
  draft: CodexDraft,
  method: string,
  params: Rec,
  seq: number,
  at: number | undefined,
): void {
  if (params.threadId !== draft.next.threadId) return;
  const text = isTypedCommand(method) ? TYPED[method](params) : undefined;
  if (!text) return;
  if (at !== undefined) {
    const kept = draft.next.items.findIndex(
      (item) => item.key.startsWith(KEPT_COMMAND_KEY) && isShownAs(item, { at, text }),
    );
    if (kept >= 0) draft.removeItem(kept);
  }
  draft.push({
    kind: "user",
    key: `${TYPED_COMMAND_KEY}${seq}`,
    text,
    images: [],
    state: "taken",
    at,
  });
}
