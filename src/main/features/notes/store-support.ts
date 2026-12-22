import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { createLogger } from "../../../shared/log/main";
import { markdownToBlocks } from "../../../shared/notes/from-markdown";
import type { LineReport } from "../../../shared/notes/line-report";
import {
  LIVE_ANSWER_CLOCK_TOLERANCE_MS,
  liveAnswerTime,
  MAX_EARLIER_SESSIONS,
  MAX_NOTE_LINK_BYTES,
  MAX_NOTE_LINKS,
  type NewNoteLink,
  type NoteConversation,
  type NoteLastAnswer,
  type NoteLink,
  type NoteLinkEntry,
  NoteLinkIdSchema,
  type NoteLinkPatch,
  NoteLinkSchema,
} from "../../../shared/notes/links";
import { type DocNode, docToMarkdown, escapeText } from "../../../shared/notes/markdown";
import {
  RecordingIdSchema,
  type RecordingSummary,
  RecordingSummarySchema,
} from "../../../shared/notes/summary";
import { RECORDING_ID_RE } from "../../../shared/notes/transcript";
import {
  NOTE_DIRS,
  type NoteCounts,
  type NoteFile,
  type NoteRecordingSummary,
  type NoteSummary,
} from "../../../shared/notes/types";
import { renameOnceUnlocked } from "../../infra/storage/state-file";

export const log = createLogger("notes");

export const EMPTY_DOC: DocNode = { type: "doc", content: [{ type: "paragraph" }] };
export const LINKS_JSON = "links.json";
const NOTE_JSON = "note.json";
const RECENT_SUMMARIES = 50;
const LinksFileSchema = z.object({
  version: z.literal(1),
  conversations: z.record(z.string(), z.unknown()),
  summaries: z.record(z.string(), z.unknown()).catch({}),
  summaryHistory: z.array(RecordingIdSchema).optional().catch(undefined),
});

export interface LinksFile {
  version: 1;
  conversations: Record<string, NoteLink>;
  summaries: Record<string, unknown>;
  summaryHistory?: string[];
}

export interface LinkIndex {
  byConversation: Map<string, Set<string>>;
  byNote: Map<string, Set<string>>;
}

export function tabLinkKey({
  workspaceId,
  tabId,
}: Pick<NoteConversation, "workspaceId" | "tabId">) {
  return `tab:${workspaceId}:${tabId}`;
}

export function indexNote(index: LinkIndex, noteId: string, links: readonly NoteLink[]) {
  const keys = new Set<string>();
  for (const link of links) {
    keys.add(tabLinkKey(link));
    if (link.session) keys.add(`session:${link.session}`);
    for (const session of link.sessions ?? []) keys.add(`session:${session}`);
    if (link.kind === "live") {
      keys.add(`live:${tabLinkKey(link)}`);
      if (link.session) keys.add(`live:session:${link.session}`);
    }
  }
  for (const key of index.byNote.get(noteId) ?? []) {
    if (keys.has(key)) continue;
    const notes = index.byConversation.get(key);
    notes?.delete(noteId);
    if (notes?.size === 0) index.byConversation.delete(key);
  }
  for (const key of keys) {
    let notes = index.byConversation.get(key);
    if (!notes) {
      notes = new Set();
      index.byConversation.set(key, notes);
    }
    notes.add(noteId);
  }
  if (keys.size) index.byNote.set(noteId, keys);
  else index.byNote.delete(noteId);
}

export function sameTab(link: NoteLink, tab: NoteConversation): boolean {
  return (
    link.agent === tab.agent && link.workspaceId === tab.workspaceId && link.tabId === tab.tabId
  );
}

export function sameSession(link: NoteLink, tab: NoteConversation): boolean {
  return (
    link.agent === tab.agent &&
    tab.session !== undefined &&
    (link.session === tab.session || link.sessions?.includes(tab.session) === true)
  );
}

export function sameLiveConversation(
  link: NoteLink,
  target: NoteConversation & { profileId?: string },
) {
  return (
    link.kind === "live" &&
    (sameTab(link, target) ||
      (link.agent === target.agent &&
        target.session !== undefined &&
        link.session === target.session &&
        link.profileId === target.profileId))
  );
}

export function newerLiveAnswer(
  previous: NoteLastAnswer | undefined,
  incoming: NoteLastAnswer,
  now: number,
): NoteLastAnswer {
  const at = liveAnswerTime(incoming.at, now);
  if (previous) {
    const keep =
      previous.at > now + LIVE_ANSWER_CLOCK_TOLERANCE_MS
        ? previous.text === incoming.text
        : previous.at > at;
    if (keep) return previous;
  }
  return { ...incoming, at };
}

export const PRUNE_AFTER_MS = 10 * 60 * 1000;

export class NoteError extends Error {
  constructor(
    readonly code: "not-found" | "bad-request" | "conflict",
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export function noteGone(id: string): (error: unknown) => never {
  return (error) => {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== undefined && code !== "ENOENT" && code !== "ENOTDIR") throw error;
    throw new NoteError("not-found", `no note ${id}`);
  };
}

export function locationDirName(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export function newNoteId(now = Date.now()): string {
  return `n${now.toString(36)}${randomBytes(3).toString("hex")}`;
}

export function noteIdOf(key: string): string {
  return `n${createHash("sha256").update(key).digest("hex").slice(0, 20)}`;
}

export function newSketchId(now = Date.now()): string {
  return `s${now.toString(36)}${randomBytes(2).toString("hex")}`;
}

export interface SavedLineReport {
  report: LineReport;
  updatedAt: number;
  checkedAt?: number;
}

async function unreadableLinks(dir: string, empty: LinksFile): Promise<LinksFile> {
  try {
    await fs.rename(path.join(dir, LINKS_JSON), path.join(dir, unreadableName(LINKS_JSON)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return empty;
  }
  log.error(`the linked conversations of note ${path.basename(dir)} were unreadable and set aside`);
  return empty;
}

export async function readLinks(dir: string): Promise<LinksFile> {
  const empty: LinksFile = { version: 1, conversations: {}, summaries: {} };
  try {
    const handle = await fs.open(path.join(dir, LINKS_JSON), "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_NOTE_LINK_BYTES) return empty;
      const bytes = await handle.readFile();
      if (bytes.length > MAX_NOTE_LINK_BYTES) return empty;
      const file = LinksFileSchema.safeParse(JSON.parse(bytes.toString("utf8")));
      if (!file.success) return await unreadableLinks(dir, empty);
      empty.summaries = file.data.summaries;
      if (file.data.summaryHistory) empty.summaryHistory = file.data.summaryHistory;
      let count = 0;
      for (const [id, value] of Object.entries(file.data.conversations)) {
        if (!NoteLinkIdSchema.safeParse(id).success) continue;
        const link = NoteLinkSchema.safeParse(value);
        if (!link.success) continue;
        empty.conversations[id] = link.data;
        if (++count === MAX_NOTE_LINKS) break;
      }
      return empty;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    if (error instanceof SyntaxError) return unreadableLinks(dir, empty);
    throw error;
  }
}

export async function writeLinks(dir: string, file: LinksFile): Promise<void> {
  await writeAtomic(path.join(dir, LINKS_JSON), encodeLinks(file), true);
}

export function encodeLinks(file: LinksFile): string {
  const data = `${JSON.stringify(file)}\n`;
  if (Buffer.byteLength(data) > MAX_NOTE_LINK_BYTES)
    throw new NoteError("bad-request", "The note's linked conversations exceed 256 KB");
  return data;
}

export function summariesOf(file: LinksFile): Record<string, RecordingSummary> {
  const entries: [string, RecordingSummary][] = [];
  for (const [id, value] of Object.entries(file.summaries)) {
    if (!RECORDING_ID_RE.test(id)) continue;
    const state = RecordingSummarySchema.safeParse(value);
    if (state.success) entries.push([id, state.data]);
  }
  return Object.fromEntries(entries);
}

export function compactSummaries(file: LinksFile, summaries = summariesOf(file)): void {
  const entries = Object.entries(summaries).sort(
    ([, a], [, b]) =>
      ("endedAt" in b ? b.endedAt : b.startedAt) - ("endedAt" in a ? a.endedAt : a.startedAt),
  );
  const history = new Set(file.summaryHistory);
  const keep: typeof entries = [];
  for (const entry of entries) {
    const [id, state] = entry;
    if (
      keep.length < RECENT_SUMMARIES ||
      state.state === "running" ||
      state.state === "review" ||
      (state.state === "done" && !state.seen)
    ) {
      keep.push(entry);
      history.delete(id);
    } else {
      history.add(id);
    }
  }
  file.summaries = Object.fromEntries(keep);
  file.summaryHistory = history.size ? [...history] : undefined;
}

export function newLinkEntry(file: LinksFile, link: NewNoteLink): NoteLinkEntry {
  if (Object.keys(file.conversations).length >= MAX_NOTE_LINKS)
    throw new NoteError("bad-request", "Too many conversations linked to this note");
  const id = `l${randomBytes(8).toString("hex")}`;
  const now = Date.now();
  const entry = { ...link, createdAt: now, updatedAt: now };
  file.conversations[id] = entry;
  return { id, link: entry };
}

export function earlierSessions(link: NoteLink, session: string | undefined): string[] | undefined {
  if (session === link.session) return link.sessions;
  const previous = link.session ? [link.session, ...(link.sessions ?? [])] : link.sessions;
  return (
    previous && [...new Set(previous)].filter((id) => id !== session).slice(0, MAX_EARLIER_SESSIONS)
  );
}

export function patchLink(file: LinksFile, id: string, patch: NoteLinkPatch): boolean {
  if (!Object.hasOwn(file.conversations, id)) return false;
  const current = file.conversations[id];
  const { profileId, session, ...target } = patch;
  const next = { ...current, ...target };
  if (profileId === null) delete next.profileId;
  else if (profileId !== undefined) next.profileId = profileId;
  if (session !== undefined && session !== current.session) {
    next.session = session;
    const previous = earlierSessions(current, session);
    if (previous) next.sessions = previous;
  }
  if (isDeepStrictEqual(next, current)) return false;
  file.conversations[id] = { ...next, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
  return true;
}

export function countsOf(doc: DocNode): NoteCounts {
  const counts: NoteCounts = { sketches: 0, files: 0, images: 0, todos: 0, todosDone: 0 };
  const walk = (n: DocNode) => {
    if (n.type === "sketch") counts.sketches++;
    else if (n.type === "noteFile") counts.files++;
    else if (n.type === "noteImage") counts.images++;
    else if (n.type === "taskItem") {
      counts.todos++;
      if (n.attrs?.checked) counts.todosDone++;
    }
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return counts;
}

export function assetsOf(doc: DocNode): Set<string> {
  const used = new Set<string>();
  const walk = (n: DocNode) => {
    const src = typeof n.attrs?.src === "string" ? n.attrs.src : "";
    if (n.type === "sketch") {
      const id = typeof n.attrs?.id === "string" ? n.attrs.id : "";
      if (id) {
        used.add(`${NOTE_DIRS.sketches}/${id}.excalidraw`);
        used.add(`${NOTE_DIRS.sketches}/${id}.svg`);
      }
      if (src) used.add(src);
    } else if ((n.type === "noteImage" || n.type === "noteFile") && src) used.add(src);
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return used;
}

export function excerptOf(doc: DocNode, max = 120): string {
  const parts: string[] = [];
  let length = 0;
  const walk = (n: DocNode): boolean => {
    if (n.type === "text" && n.text) {
      parts.push(n.text);
      length += n.text.length;
      return length >= max;
    }
    for (const c of n.content ?? []) {
      if (walk(c)) return true;
      if (c.type === "paragraph" || c.type === "heading") parts.push(" ");
    }
    return false;
  };
  walk(doc);
  return parts.join("").replace(/\s+/g, " ").trim().slice(0, max);
}

export function summaryOf(note: NoteFile, recording?: NoteRecordingSummary): NoteSummary {
  return {
    id: note.id,
    title: note.title,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    counts: countsOf(note.doc),
    excerpt: excerptOf(note.doc),
    ...(recording ? { recording } : {}),
  };
}

export function noteMarkdown(note: Pick<NoteFile, "title" | "doc">): string {
  const body = docToMarkdown(note.doc);
  const title = escapeText(note.title.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim());
  return title ? `# ${title}\n\n${body}` : body;
}

async function rebuildNote(dir: string): Promise<NoteFile> {
  const file = path.join(dir, NOTE_JSON);
  const markdown = await fs.readFile(path.join(dir, "note.md"), "utf8");
  const { birthtimeMs, mtimeMs } = await fs.stat(file);
  const heading = /^# (.*)(?:\n+|$)/.exec(markdown);
  const content = markdownToBlocks(heading ? markdown.slice(heading[0].length) : markdown);
  const note: NoteFile = {
    version: 1,
    id: path.basename(dir),
    title: (heading?.[1] ?? "").replace(/\\([^A-Za-z0-9\s])/g, "$1"),
    createdAt: Math.round(birthtimeMs || mtimeMs),
    updatedAt: Math.round(mtimeMs),
    doc: content.length ? { type: "doc", content } : EMPTY_DOC,
  };
  await fs.copyFile(file, path.join(dir, unreadableName(NOTE_JSON)));
  await writeAtomic(file, `${JSON.stringify(note)}\n`, true);
  log.error(`note ${note.id} was unreadable and rebuilt from its Markdown`);
  return note;
}

function unreadableName(name: string): string {
  return `${name}.unreadable-${stamp()}-${randomBytes(3).toString("hex")}`;
}

export async function readNote(dir: string): Promise<NoteFile> {
  const note = await readJson<NoteFile>(path.join(dir, NOTE_JSON)).catch((error: unknown) => {
    if (!(error instanceof SyntaxError)) throw error;
    return rebuildNote(dir);
  });
  if (note?.version !== 1 || typeof note.id !== "string") throw new Error("not a note");
  return note;
}

export async function writeNote(
  dir: string,
  note: NoteFile,
  onDocumentWritten?: (updatedAt: number) => void,
): Promise<void> {
  await writeAtomic(path.join(dir, NOTE_JSON), `${JSON.stringify(note)}\n`, true);
  onDocumentWritten?.(note.updatedAt);
  await writeAtomic(path.join(dir, "note.md"), noteMarkdown(note));
}

export async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await fs.readFile(file, "utf8")) as T;
}

export async function writeAtomic(file: string, data: string, synced = false): Promise<void> {
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  const handle = await fs.open(tmp, "wx");
  try {
    try {
      await fs.writeFile(handle, data);
      if (synced) await handle.sync();
    } finally {
      await handle.close();
    }
    await renameOnceUnlocked(tmp, file);
  } catch (error) {
    try {
      await fs.unlink(tmp);
    } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") {
        log.warn(`Could not remove temporary note file: ${String(cleanupError)}`);
      }
    }
    throw error;
  }
}

export async function readdirSafe(dir: string): Promise<string[]> {
  return fs.readdir(dir).catch(() => []);
}

export async function exists(p: string): Promise<boolean> {
  return fs
    .access(p)
    .then(() => true)
    .catch(() => false);
}

export async function sizeOf(p: string): Promise<number> {
  const stat = await fs.stat(p).catch(() => null);
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  for (const name of await readdirSafe(p)) total += await sizeOf(path.join(p, name));
  return total;
}

export function safeName(name: string): string {
  const cleaned = name
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it takes out
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 180)
    .replace(/[. ]+$/, "");
  if (!cleaned) return "file";
  return /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(cleaned)
    ? `_${cleaned}`
    : cleaned;
}

export async function claimFree(
  dir: string,
  name: string,
  create: (file: string) => Promise<void>,
): Promise<string> {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? name : `${stem} (${i})${ext}`;
    try {
      await create(path.join(dir, candidate));
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

export function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
