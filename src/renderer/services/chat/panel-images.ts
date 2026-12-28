import { drivePathKey } from "../../../shared/fs/drive-path";
import { imageFileOf, type ShownImage } from "./image-look";
import { fileKind, resolveFilePath } from "./links";
import {
  type AssistantBlock,
  type ChatItem,
  type ImageBlock,
  opensTurn,
  type ToolCall,
} from "./model";
import {
  attachedImagesOf,
  CODE_RE,
  cachedWrittenLinksIn,
  firstOfEachTarget,
  linkTarget,
  looksLikePath,
  sentFilesOf,
  touchedFiles,
  writtenImagesIn,
} from "./panel-result-entries";
import { rec, str } from "./values";

const MAX_AGENT_DEPTH = 4;

const LOOK_TOOLS = new Set(["Read", "ViewImage"]);

export function imagesOf(
  items: readonly ChatItem[],
  tools: Record<string, ToolCall>,
  cwd: string,
  agentItems: Readonly<Record<string, readonly ChatItem[]>> = {},
  served: (attached: string) => boolean = () => false,
  reads = true,
): ShownImage[] {
  const out: ShownImage[] = [];
  const byFile = new Map<string, number>();
  const seen = new Set<ImageBlock>();
  const touched = touchedFiles(tools, cwd);
  const addFile = (named: string, image?: ImageBlock, placed?: ReadonlySet<string>) => {
    const file = resolveFilePath(named, cwd);
    if (!file || fileKind(file) !== "image") return;
    if (image) {
      if (seen.has(image)) return;
      seen.add(image);
    }
    const shows = placed?.has(file) === true;
    const at = byFile.get(file);
    if (at === undefined) {
      byFile.set(file, out.length);
      out.push(image ? { file, image } : { file, ...(shows ? { placed: true } : {}) });
    } else if (image && !out[at].image) {
      out[at] = { ...out[at], image };
    } else if (image) {
      byFile.set(file, out.length);
      out.push({ file, image });
    } else if (shows && !out[at].placed) {
      out[at] = { ...out[at], placed: true };
    }
  };
  const addData = (image: ImageBlock) => {
    if (seen.has(image)) return;
    seen.add(image);
    out.push({ image });
  };
  const walk = (items: readonly ChatItem[], depth: number) => {
    for (const item of items) {
      if (item.kind === "user") {
        for (const image of item.images) addData(image);
        const attached = attachedImagesOf(item, cwd);
        const placed = new Set(attached.filter(served));
        for (const file of attached) addFile(file, undefined, placed);
        continue;
      }
      if (item.kind !== "assistant") continue;
      for (const block of item.blocks) {
        if (block.type === "text") {
          const placed = new Set(placedImages(block, tools, cwd));
          for (const named of filesNamedIn(block.text, cwd, touched)) {
            addFile(named, undefined, placed);
          }
          continue;
        }
        const tool = block.type === "tool" ? tools[block.toolUseId] : undefined;
        if (!tool) continue;
        if (reads) {
          const read = imageFileOf(tool.input);
          const given = tool.result?.images ?? [];
          for (const image of given) {
            if (read) addFile(read, image);
            else addData(image);
          }
          if (read && given.length === 0 && LOOK_TOOLS.has(tool.name)) addFile(read);
        }
        const sent = new Set(placedImages(block, tools, cwd));
        for (const file of sentFilesOf(tool)) addFile(file, undefined, sent);
        const written = str(rec(tool.input)?.file_path);
        if (tool.name === "Write" && tool.status === "done" && written) {
          if (rec(tool.result?.structured)?.type === "create") addFile(written);
        }
        const nested = agentItems[tool.id];
        if (nested && depth < MAX_AGENT_DEPTH) walk(nested, depth + 1);
      }
    }
  };
  walk(items, 0);
  return out;
}

function filesNamedIn(text: string, cwd: string, touched: ReadonlySet<string>): string[] {
  const named: { at: number; path: string }[] = [];
  for (const link of firstOfEachTarget(cachedWrittenLinksIn(text))) {
    const target = linkTarget(link);
    if (!/^https?:\/\//.test(target) && looksLikePath(target)) {
      named.push({ at: link.at, path: target });
    }
  }
  for (const match of text.matchAll(CODE_RE)) {
    const path = looksLikePath(match[1]) ? resolveFilePath(match[1], cwd) : null;
    if (path && touched.has(drivePathKey(path))) named.push({ at: match.index, path: match[1] });
  }
  return named.sort((a, b) => a.at - b.at).map(({ path }) => path);
}

function placedImages(
  block: AssistantBlock,
  tools: Record<string, ToolCall>,
  cwd: string,
): string[] {
  let named: string[] = [];
  if (block.type === "text") named = writtenImagesIn(block.text);
  else if (block.type === "tool" && tools[block.toolUseId]?.status === "done") {
    named = sentFilesOf(tools[block.toolUseId]);
  }
  return named.flatMap((target) => {
    const path = resolveFilePath(target, cwd);
    return path && fileKind(path) === "image" ? [path] : [];
  });
}

export interface ImagesShownEarlier {
  byPart: ReadonlyMap<AssistantBlock | string, ReadonlySet<string>>;
  inLastTurn: ReadonlySet<string>;
}

export function imagesShownEarlier(
  items: readonly ChatItem[],
  tools: Record<string, ToolCall>,
  cwd: string,
): ImagesShownEarlier {
  const byPart = new Map<AssistantBlock | string, ReadonlySet<string>>();
  let seen = new Set<string>();
  for (const item of items) {
    if (opensTurn(item)) {
      seen = new Set();
      continue;
    }
    if (item.kind !== "assistant") continue;
    for (const block of item.blocks) {
      const files = placedImages(block, tools, cwd);
      if (files.length === 0) continue;
      const again = new Set(files.filter((file) => seen.has(file)));
      if (again.size > 0) byPart.set(block.type === "tool" ? block.toolUseId : block, again);
      for (const file of files) seen.add(file);
    }
  }
  return { byPart, inLastTurn: seen };
}
