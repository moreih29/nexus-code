import { isAutoMountPath, isNetworkLink } from "../../../shared/fs/outside-url";
import { isUnder, isWindowsPath } from "../../../shared/fs/relative-path";
import type { FileLinkSource, LinkedFile } from "./chat-files";
import { linkPlaceIndex, linkPlaces } from "./link-places";
import { fileKind, resolveFilePath } from "./links";
import { type ChatItem, opensTurn, type ToolCall } from "./model";
import { changedFilesOf } from "./panel-edits";
import {
  attachedFilesIn,
  resultHref,
  resultSources,
  resultsOf,
  sentFilesOf,
  touchedFiles,
  writtenImagesIn,
} from "./panel-result-entries";
import { rec, str } from "./panel-values";

export interface AnswerExtras {
  files: string[];
  elsewhere?: Record<string, string[]>;
}

const answerLinkMaps = new WeakMap<AnswerExtras, Readonly<Record<string, LinkedFile>>>();

export function answerLinks(extras: AnswerExtras): Readonly<Record<string, LinkedFile>> {
  return answerLinkMaps.get(extras) ?? {};
}

export const MAX_ANSWER_FILES = 8;

export function answerExtras(
  items: ChatItem[],
  tools: Record<string, ToolCall>,
  cwd: string,
  lastDone: boolean,
): Map<ChatItem, AnswerExtras> {
  const out = new Map<ChatItem, AnswerExtras>();
  const touched = touchedFiles(tools, cwd);
  const places = linkPlaceIndex(tools, cwd);
  let turn: ChatItem[] = [];
  const close = () => {
    const answer = [...turn].reverse().find((item) => item.kind === "assistant");
    if (!answer) return;
    const named: string[] = [];
    const sources = new Map<string, FileLinkSource>();
    const hrefs = new Map<string, string>();
    const shown = new Set<string>();
    const showHere = (target: string) => {
      const path = resolveFilePath(target, cwd);
      if (path) shown.add(path);
    };
    for (const item of turn) {
      if (item.kind !== "assistant") continue;
      for (const block of item.blocks) {
        if (block.type === "text") {
          for (const target of writtenImagesIn(block.text)) showHere(target);
        }
        const tool = block.type === "tool" ? tools[block.toolUseId] : undefined;
        if (!tool) continue;
        for (const file of sentFilesOf(tool)) showHere(file);
        const path = str(rec(tool.input)?.file_path);
        if (tool.name === "Write" && tool.status === "done" && path) {
          if (rec(tool.result?.structured)?.type === "create") {
            named.push(path);
            if (!sources.has(path)) sources.set(path, { kind: "tool", toolUseId: tool.id });
          }
        }
      }
    }
    for (const result of resultsOf(turn, {}, cwd, touched)) {
      if (result.kind !== "file") continue;
      named.push(result.target);
      const source = resultSources.get(result);
      if (source && !sources.has(result.target)) sources.set(result.target, source);
      if (!hrefs.has(result.target)) hrefs.set(result.target, resultHref(result));
    }
    const files: string[] = [];
    const elsewhere: Record<string, string[]> = {};
    const links: Record<string, LinkedFile> = {};
    for (const target of named) {
      const [path, ...others] = linkPlaces(target, places).map((place) => place.path);
      if (!path || shown.has(path) || files.includes(path)) continue;
      files.push(path);
      if (others.length > 0) elsewhere[path] = others;
      const source = sources.get(target);
      if (source) links[path] = { href: hrefs.get(target) ?? target, source };
    }
    if (files.length > 0) {
      const extras: AnswerExtras = {
        files,
        ...(Object.keys(elsewhere).length > 0 ? { elsewhere } : {}),
      };
      answerLinkMaps.set(extras, links);
      out.set(answer, extras);
    }
  };
  for (const item of items) {
    if (opensTurn(item)) {
      close();
      turn = [];
    } else turn.push(item);
  }
  if (lastDone) close();
  return out;
}

export interface OutsideLinks {
  files: string[];
  opened: string[];
}

export const MAX_OUTSIDE_FILES = 2000;

export function outsideLinksOf(
  items: ChatItem[],
  tools: Record<string, ToolCall>,
  cwd: string,
  root: string,
  looked: readonly string[] = [],
  attached?: (file: string) => boolean,
  opened: readonly string[] = [],
): OutsideLinks {
  if (!root) return { files: [], opened: [] };
  const outside = (file: string) => !isUnder(file, root);
  const named = new Set<string>(looked.filter(outside));
  for (const tool of Object.values(tools)) {
    if (tool.status !== "done") continue;
    const input = rec(tool.input);
    const path = str(input?.file_path) ?? str(input?.notebook_path);
    for (const file of path ? [path, ...sentFilesOf(tool)] : sentFilesOf(tool)) {
      const abs = resolveFilePath(file, cwd);
      if (abs && outside(abs)) named.add(abs);
    }
  }
  for (const file of attachedFilesIn(items, cwd)) {
    if (outside(file) && (attached?.(file) ?? true)) named.add(file);
  }
  for (const file of outsideLinkedFiles(
    items,
    tools,
    cwd,
    root,
    (target) => !isNetworkLink(target),
  )) {
    if (fileKind(file) === "image") named.add(file);
  }
  return {
    files: [...named].filter((file) => !isAutoMountPath(file)).slice(-MAX_OUTSIDE_FILES),
    opened: [...new Set(opened.filter(outside))].slice(-MAX_OUTSIDE_FILES),
  };
}

export function outsideLinkedFiles(
  items: ChatItem[],
  tools: Record<string, ToolCall>,
  cwd: string,
  root: string,
  keep: (target: string) => boolean = () => true,
): string[] {
  if (!root) return [];
  const named = new Set<string>();
  const places = linkPlaceIndex(tools, cwd);
  for (const result of resultsOf(items, {}, cwd, touchedFiles(tools, cwd))) {
    if (result.kind !== "file" || !keep(result.target)) continue;
    for (const place of linkPlaces(result.target, places)) {
      if (!isUnder(place.path, root)) named.add(place.path);
    }
  }
  return [...named].slice(-MAX_OUTSIDE_FILES);
}

export function hostedOutsideFiles(
  items: ChatItem[],
  tools: Record<string, ToolCall>,
  cwd: string,
  root: string,
  attached?: (file: string) => boolean,
): string[] {
  if (!root) return [];
  const named = new Set<string>();
  for (const tool of Object.values(tools)) {
    const input = rec(tool.input);
    const path = str(input?.file_path) ?? str(input?.notebook_path);
    for (const file of path ? [path, ...sentFilesOf(tool)] : sentFilesOf(tool)) {
      const abs = resolveFilePath(file, cwd);
      if (abs && !isUnder(abs, root)) named.add(abs);
    }
  }
  for (const file of outsideLinkedFiles(items, tools, cwd, root)) named.add(file);
  for (const file of outsideLinksOf(items, {}, cwd, root, [], attached).files) named.add(file);
  return [...named].slice(-MAX_OUTSIDE_FILES);
}

const SHARE_FILE = /^\/\/([^/]+)\/([^/]+)\/(.+)$/;

function onShare(path: string): boolean {
  const [, host, share, rest] = SHARE_FILE.exec(path) ?? [];
  if (!host || !share || !rest || /^[.?]+$/.test(host)) return false;
  return [share, ...rest.split("/")].every((part) => part !== "" && part !== "." && part !== "..");
}

export function changedShareFiles(tools: Record<string, ToolCall>, root: string): string[] {
  if (!isWindowsPath(root)) return [];
  return changedFilesOf(tools)
    .map((file) => file.path)
    .filter((path) => onShare(path) && !isUnder(path, root));
}

export interface ContextCategory {
  name: string;
  tokens: number;
}

export interface ContextSummary {
  used: ContextCategory[];
  totalTokens: number;
  maxTokens: number;
  free?: number;
  percentage?: number;
}

export function contextOf(usage: unknown): ContextSummary | null {
  const body = rec(usage);
  if (!body || !Array.isArray(body.categories)) return null;
  const used: ContextCategory[] = [];
  let free: number | undefined;
  for (const raw of body.categories) {
    const category = rec(raw);
    const name = str(category?.name);
    const tokens = category?.tokens;
    if (!category || !name || typeof tokens !== "number") continue;
    if (category.kind === "free") free = tokens;
    else if (category.kind === "used") used.push({ name, tokens });
  }
  const totalTokens = typeof body.totalTokens === "number" ? body.totalTokens : 0;
  const maxTokens = typeof body.maxTokens === "number" ? body.maxTokens : 0;
  return {
    used,
    totalTokens,
    maxTokens,
    ...(free !== undefined ? { free } : {}),
    ...(typeof body.percentage === "number" ? { percentage: body.percentage } : {}),
  };
}

export { type UsageLimit, usageLimitsOf } from "./claude/usage-limits";
export * from "./panel-agents";
export * from "./panel-edits";
export * from "./panel-images";
export * from "./panel-result-entries";
