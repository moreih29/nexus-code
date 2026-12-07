import { type WrittenLink, writtenLinksIn } from "../../../shared/chat/link-text";
import { linkDestination, linkHrefOf } from "../../../shared/chat/link-text-scan";
import { RELAY_MARK } from "../../../shared/chat/relay";
import type { FileLinkSource } from "./chat-files";
import { attachmentTarget, isFolder, splitAttachments } from "./composer-input";
import { fileKind, resolveFilePath } from "./links";
import type { ChatItem, ToolCall, UserItem } from "./model";

import { rec, str } from "./panel-values";

export interface ResultEntry {
  kind: "file" | "url";
  target: string;
  created: boolean;
}

export const resultSources = new WeakMap<ResultEntry, FileLinkSource>();

export function resultSource(result: ResultEntry): FileLinkSource | undefined {
  return resultSources.get(result);
}

const URL_RE = /\bhttps?:\/\/[^\s<>()[\]"'`]+[^\s<>()[\]"'`.,;:!?]/g;
export const CODE_RE = /`([^`\n]+)`/g;

const EXTENSION_RE = /\.[A-Za-z0-9]{1,8}$/;

const resultHrefs = new WeakMap<ResultEntry, string>();

export function resultHref(result: ResultEntry): string {
  return resultHrefs.get(result) ?? result.target;
}

export function linkTarget(link: WrittenLink): string {
  return linkDestination(link.written);
}

const writtenLinkCache = new Map<string, readonly Readonly<WrittenLink>[]>();
const WRITTEN_LINK_CACHE_SIZE = 8;

export function cachedWrittenLinksIn(text: string): readonly Readonly<WrittenLink>[] {
  const cached = writtenLinkCache.get(text);
  if (cached) return cached;
  const links = writtenLinksIn(text);
  if (writtenLinkCache.size >= WRITTEN_LINK_CACHE_SIZE) {
    const oldest = writtenLinkCache.keys().next();
    if (!oldest.done) writtenLinkCache.delete(oldest.value);
  }
  writtenLinkCache.set(text, links);
  return links;
}

export function firstOfEachTarget(links: readonly WrittenLink[]): WrittenLink[] {
  const seen = new Set<string>();
  return links.filter((link) => {
    if (seen.has(link.written)) return false;
    seen.add(link.written);
    return true;
  });
}

export function writtenImagesIn(text: string): string[] {
  return firstOfEachTarget(cachedWrittenLinksIn(text).filter((link) => link.image)).map(linkTarget);
}

export function looksLikePath(text: string): boolean {
  if (/[\r\n\t]/.test(text) || text.length > 300) return false;
  const path = text.replace(/[#?].*$/, "").replace(/:\d+(?::\d+)?$/, "");
  if (path.startsWith("/") || path.startsWith("~/")) {
    if (/^\/[^/]+$/.test(path) && !EXTENSION_RE.test(path)) return false;
    return path.length > 1;
  }
  if (/^[A-Za-z]:[\\/]/.test(path)) return path.length > 3;
  if (path.startsWith("file:///")) return path.length > "file:///".length;
  return /^[\w. %-]+([\\/][\w. %-]+)*\.[A-Za-z0-9]{1,8}$/.test(path);
}

const FILE_TOOLS = new Set([
  "Read",
  "NotebookRead",
  "ViewImage",
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
]);

export const SEND_FILES_TOOL = "SendUserFile";

export function sentFilesOf(tool: ToolCall): string[] {
  if (tool.name !== SEND_FILES_TOOL) return [];
  const files = rec(tool.input)?.files;
  return Array.isArray(files)
    ? files.filter((file): file is string => typeof file === "string" && file !== "")
    : [];
}

export function pathKey(path: string): string {
  return /^[A-Za-z]:\//.test(path) ? path.toLowerCase() : path;
}

export function touchedFiles(tools: Record<string, ToolCall>, cwd: string): Set<string> {
  const touched = new Set<string>();
  const take = (named: string) => {
    const path = resolveFilePath(named, cwd);
    if (path) touched.add(pathKey(path));
  };
  for (const tool of Object.values(tools)) {
    for (const file of sentFilesOf(tool)) take(file);
    if (!FILE_TOOLS.has(tool.name)) continue;
    const input = rec(tool.input);
    const named = str(input?.file_path) ?? str(input?.notebook_path);
    if (named) take(named);
  }
  return touched;
}

export function resultEntryOf(
  kind: ResultEntry["kind"],
  target: string,
  created: boolean,
  source: FileLinkSource,
  href?: string,
): ResultEntry {
  const entry: ResultEntry = { kind, target, created };
  resultSources.set(entry, source);
  if (href !== undefined) resultHrefs.set(entry, href);
  return entry;
}

export function resultsOf(
  items: ChatItem[],
  tools: Record<string, ToolCall>,
  cwd: string,
  touched: ReadonlySet<string> = touchedFiles(tools, cwd),
): ResultEntry[] {
  const results: ResultEntry[] = [];
  const byTarget = new Map<string, ResultEntry>();
  const add = (
    kind: ResultEntry["kind"],
    target: string,
    source: FileLinkSource,
    created = false,
    href?: string,
  ) => {
    if (byTarget.has(target)) return;
    const entry = resultEntryOf(kind, target, created, source, href);
    byTarget.set(target, entry);
    results.push(entry);
  };
  const tookIt = (text: string) => {
    const path = resolveFilePath(text, cwd);
    return path !== null && touched.has(pathKey(path));
  };
  for (const tool of Object.values(tools)) {
    if (tool.status !== "done") continue;
    const called: FileLinkSource = { kind: "tool", toolUseId: tool.id };
    for (const file of sentFilesOf(tool)) add("file", file, called);
    if (tool.name !== "Write") continue;
    const path = str(rec(tool.input)?.file_path);
    if (path && rec(tool.result?.structured)?.type === "create") add("file", path, called, true);
  }
  for (const item of items) {
    if (item.kind !== "assistant") continue;
    const answer: FileLinkSource = { kind: "answer", itemKey: item.key };
    for (const block of item.blocks) {
      if (block.type !== "text") continue;
      for (const link of firstOfEachTarget(cachedWrittenLinksIn(block.text))) {
        const target = linkTarget(link);
        if (/^https?:\/\//.test(target)) add("url", target, answer);
        else if (looksLikePath(target))
          add("file", target, answer, false, linkHrefOf(link.written));
      }
      for (const match of block.text.matchAll(URL_RE)) add("url", match[0], answer);
      for (const match of block.text.matchAll(CODE_RE)) {
        const text = match[1];
        if (looksLikePath(text) && tookIt(text)) add("file", text, answer);
      }
    }
  }
  return results;
}

export function distinctResults(
  results: readonly ResultEntry[],
  cwd: string,
  pathOf: (target: string) => string | null = (target) => resolveFilePath(target, cwd),
): ResultEntry[] {
  const out: ResultEntry[] = [];
  const byPath = new Map<string, number>();
  for (const result of results) {
    const path = result.kind === "file" ? pathOf(result.target) : null;
    const key = path ? pathKey(path) : undefined;
    const at = key ? byPath.get(key) : undefined;
    if (at !== undefined) {
      if (result.created && !out[at].created) {
        const kept = out[at];
        out[at] = { ...kept, created: true };
        const source = resultSources.get(kept);
        if (source) resultSources.set(out[at], source);
        const href = resultHrefs.get(kept);
        if (href !== undefined) resultHrefs.set(out[at], href);
      }
      continue;
    }
    if (key) byPath.set(key, out.length);
    out.push(result);
  }
  return out;
}

const filesByItem = new WeakMap<UserItem, { cwd: string; files: string[] }>();

export function attachedFilesOf(item: UserItem, cwd: string): string[] {
  if (item.optimistic || item.text.startsWith(RELAY_MARK)) return [];
  const known = filesByItem.get(item);
  if (known?.cwd === cwd) return known.files;
  const files = splitAttachments(item.text).files.flatMap((named) => {
    const path = isFolder(named) ? null : resolveFilePath(attachmentTarget(named), cwd);
    return path ? [path] : [];
  });
  filesByItem.set(item, { cwd, files });
  return files;
}

export function attachedImagesOf(item: UserItem, cwd: string): string[] {
  return attachedFilesOf(item, cwd).filter((path) => fileKind(path) === "image");
}

export function attachedFilesIn(items: readonly ChatItem[], cwd: string): string[] {
  const files = new Set<string>();
  for (const item of items) {
    if (item.kind === "user") for (const file of attachedFilesOf(item, cwd)) files.add(file);
  }
  return [...files];
}
