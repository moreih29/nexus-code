import type { ChatItem } from "../model";
import { rec, str } from "../model-draft";
import type { CodexDraft, Rec } from "./model";

const KEY = "typed-";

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

export function pushTypedCommand(
  draft: CodexDraft,
  method: string,
  params: Rec,
  seq: number,
  at: number | undefined,
): void {
  if (params.threadId !== draft.next.threadId) return;
  const text = Object.hasOwn(TYPED, method) ? TYPED[method](params) : undefined;
  if (text) draft.push({ kind: "user", key: `${KEY}${seq}`, text, images: [], state: "taken", at });
}

export function isSaid(item: ChatItem): boolean {
  return item.kind === "user" && !item.key.startsWith(KEY);
}
