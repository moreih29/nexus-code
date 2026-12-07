import {
  type ChatPanel,
  MAX_PANEL_RESULTS,
  type ViewResult,
} from "../../../../packages/remote-protocol/src";
import { type ArtifactPage, artifactsOf } from "../chat/artifact";
import type { ChatItem, ToolCall } from "../chat/model";
import {
  distinctResults,
  type ResultEntry,
  resultEntryOf,
  resultHref,
  resultSource,
  resultsOf,
} from "../chat/panel";

const MAX_KEY = 200;
const MAX_PATH = 4096;
const MAX_TITLE = 500;
const MAX_DESCRIPTION = 2000;
export const MAX_RESULTS_BYTES = 48 * 1024;

export interface ShownResults {
  pages: ArtifactPage[];
  made: ResultEntry[];
}

export function shownResultsOf(
  items: ChatItem[],
  tools: Record<string, ToolCall>,
  cwd: string,
): ShownResults {
  const pages = artifactsOf(tools, cwd).reverse();
  const pageUrls = new Set(pages.flatMap((page) => (page.url ? [page.url] : [])));
  const made = distinctResults(resultsOf(items, tools, cwd), cwd)
    .filter((result) => !(result.kind === "url" && pageUrls.has(result.target)))
    .reverse();
  return { pages, made };
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head;
}

function pageOf(page: ArtifactPage): ViewResult | null {
  if (page.toolUseId.length > MAX_KEY || page.file.length > MAX_PATH) return null;
  return {
    kind: "page",
    toolUseId: page.toolUseId,
    file: page.file,
    ...(page.url && page.url.length <= MAX_PATH ? { url: page.url } : {}),
    ...(page.title ? { title: cut(page.title, MAX_TITLE) } : {}),
    ...(page.description ? { description: cut(page.description, MAX_DESCRIPTION) } : {}),
  };
}

function madeOf(result: ResultEntry): ViewResult | null {
  const from = resultSource(result);
  const source =
    from?.kind === "tool" && from.toolUseId.length <= MAX_KEY
      ? { kind: "tool" as const, toolUseId: from.toolUseId }
      : from?.kind === "answer" && from.itemKey.length <= MAX_KEY
        ? { kind: "answer" as const, itemKey: from.itemKey }
        : null;
  if (!source || result.target.length > MAX_PATH) return null;
  if (result.kind === "url") return { kind: "url", url: result.target, source };
  const href = resultHref(result);
  return {
    kind: "file",
    target: result.target,
    ...(href !== result.target && href.length <= MAX_PATH ? { href } : {}),
    created: result.created,
    source,
  };
}

export function panelResultsOf({
  pages,
  made,
}: ShownResults): Pick<ChatPanel, "results" | "resultsTruncated"> {
  const all = [
    ...pages.flatMap((page) => pageOf(page) ?? []),
    ...made.flatMap((result) => madeOf(result) ?? []),
  ];
  const results: ViewResult[] = [];
  let bytes = 0;
  for (const result of all) {
    if (results.length === MAX_PANEL_RESULTS) break;
    bytes += new TextEncoder().encode(JSON.stringify(result)).length + 1;
    if (bytes > MAX_RESULTS_BYTES) break;
    results.push(result);
  }
  return { results, ...(results.length < all.length ? { resultsTruncated: true } : {}) };
}

export function givenResultsOf(results: readonly ViewResult[]): ShownResults {
  const pages: ArtifactPage[] = [];
  const made: ResultEntry[] = [];
  for (const result of results) {
    if (result.kind === "page") {
      pages.push({
        toolUseId: result.toolUseId,
        file: result.file,
        ...(result.url ? { url: result.url } : {}),
        ...(result.title ? { title: result.title } : {}),
        ...(result.description ? { description: result.description } : {}),
        update: false,
      });
    } else if (result.kind === "url") {
      made.push(resultEntryOf("url", result.url, false, result.source));
    } else {
      made.push(resultEntryOf("file", result.target, result.created, result.source, result.href));
    }
  }
  return { pages, made };
}
