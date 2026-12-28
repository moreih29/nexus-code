import { isRelayHeader, RELAY_MARK, relaySenderOf } from "../../../../shared/chat/relay";
import type { UserItem } from "../model";
import type { Draft } from "../model-draft";
import { rec, str } from "../values";

const textIn = (block: unknown): string | undefined => {
  const read = rec(block);
  return read?.type === "text" ? (str(read.text) ?? "") : undefined;
};

function mergedParts(content: unknown, earlier?: readonly unknown[]): unknown[][] | null {
  if (!Array.isArray(content)) return null;
  const parts: unknown[][] = [];
  let open: unknown[] = [];
  let relayed = false;
  for (const block of content) {
    open.push(block);
    const text = textIn(block);
    if (text === undefined) continue;
    if (text.startsWith(RELAY_MARK)) relayed = true;
    if (isRelayHeader(text)) continue;
    parts.push(open);
    open = [];
  }
  if (open.length > 0) parts.push(open);
  if (parts.length < 2 || !(relayed || earlier?.length === parts.length - 1)) return null;
  return parts.map((part, i) => (i < parts.length - 1 ? part.map(withoutJoin) : part));
}

function withoutJoin(block: unknown): unknown {
  const text = textIn(block);
  if (text === undefined || isRelayHeader(text) || !text.endsWith("\n")) return block;
  return { ...rec(block), text: text.slice(0, -1) };
}

const QUEUED_KEPT = 200;

export class QueuedTexts {
  private readonly texts: string[] = [];

  note(entry: Record<string, unknown>): void {
    if (entry.type !== "queue-operation" || entry.operation !== "enqueue") return;
    if (typeof entry.content !== "string") return;
    this.texts.push(entry.content);
    if (this.texts.length > QUEUED_KEPT) this.texts.shift();
  }

  partsOf(text: string, count: number): string[] | null {
    const used = this.match(text, count, []);
    if (!used) return null;
    const parts = used.map((at) => this.texts[at]);
    for (const at of [...used].sort((x, y) => y - x)) this.texts.splice(at, 1);
    return parts;
  }

  private match(rest: string, count: number, used: number[]): number[] | null {
    for (const [at, text] of this.texts.entries()) {
      if (used.includes(at)) continue;
      if (count === 1) {
        if (rest === text) return [...used, at];
      } else if (rest.startsWith(`${text}\n`)) {
        const found = this.match(rest.slice(text.length + 1), count - 1, [...used, at]);
        if (found) return found;
      }
    }
    return null;
  }
}

export function partsOfEntry(content: unknown, sent: unknown, queued: QueuedTexts) {
  const earlier: unknown[] | undefined = Array.isArray(sent) && sent.length > 0 ? sent : undefined;
  const texts =
    typeof content === "string" && earlier
      ? (queued.partsOf(content, earlier.length + 1) ?? atHeaders(content))
      : null;
  const parts = texts?.map((text) => [{ type: "text", text }]) ?? mergedParts(content, earlier);
  if (!parts || parts.length < 2) return null;
  const uuids = earlier?.length === parts.length - 1 ? earlier : [];
  return parts.map((part, i) => ({ content: part, uuid: uuids[i], last: i === parts.length - 1 }));
}

function atHeaders(text: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (let at = text.indexOf(`\n${RELAY_MARK}`); at >= 0; ) {
    if (relaySenderOf(text.slice(at + 1))) {
      parts.push(text.slice(from, at));
      from = at + 1;
    }
    at = text.indexOf(`\n${RELAY_MARK}`, at + 1);
  }
  return [...parts, text.slice(from)];
}

function takenBefore(draft: Draft, end: number): { at: number; item: UserItem }[] {
  const found: { at: number; item: UserItem }[] = [];
  for (let at = end - 1; at >= 0; at--) {
    const item = draft.next.items[at];
    if (item.kind !== "user" || item.state !== "taken") break;
    found.unshift({ at, item });
  }
  return found;
}

export function ownWords(draft: Draft, text: string): string {
  const before = takenBefore(draft, draft.next.items.length).map(({ item }) => item.text.trimEnd());
  for (let from = 0; from < before.length; from++) {
    let rest = text;
    const all = before.slice(from).every((words) => {
      if (!words || !rest.startsWith(`${words}\n`)) return false;
      rest = rest.slice(words.length).replace(/^\n+/, "");
      return true;
    });
    if (all && rest) return rest;
  }
  return text;
}

export function markMerged(draft: Draft, text: string, uuid: string | undefined): void {
  const end = draft.next.items.findIndex((item) => item.kind === "user" && item.uuid === uuid);
  const own = draft.next.items[end];
  if (!uuid || own?.kind !== "user") return;
  let rest = text.trimEnd();
  if (!rest.endsWith(own.text.trimEnd())) return;
  rest = rest.slice(0, rest.length - own.text.trimEnd().length);
  for (const { at, item } of takenBefore(draft, end).reverse()) {
    const words = item.text.trimEnd();
    rest = rest.trimEnd();
    if (!words || !rest.endsWith(words)) return;
    rest = rest.slice(0, rest.length - words.length);
    draft.replaceItem(at, { ...item, mergedInto: uuid });
  }
}

export function messageIdOf(item: Pick<UserItem, "uuid" | "mergedInto">): string | undefined {
  return item.mergedInto ?? item.uuid;
}
