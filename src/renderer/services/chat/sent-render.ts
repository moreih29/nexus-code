import { useEffect, useRef } from "react";
import { isUnder } from "../../../shared/fs/relative-path";
import { isAgentViewShown } from "../../state/stores/agent-view";
import { placeLocalFile } from "../agent-view/file-tabs";
import { fileKind, resolveFilePath } from "./links";
import type { ToolCall } from "./model";
import { openFileBeside } from "./open-beside";
import { SEND_FILES_TOOL, sentFilesOf } from "./panel";

const UNFINISHED: ReadonlySet<ToolCall["status"]> = new Set(["streaming", "running"]);

function rendersByType(path: string): boolean {
  const kind = fileKind(path);
  return kind === "image" || kind === "pdf" || /\.html?$/i.test(path);
}

export function filesToRender(tool: ToolCall, cwd: string): string[] {
  if (tool.name !== SEND_FILES_TOOL || tool.status !== "done" || tool.result?.isError) return [];
  const display = (tool.input as { display?: unknown } | null)?.display;
  if (display === "attach") return [];
  return sentFilesOf(tool).flatMap((file) => {
    const path = resolveFilePath(file, cwd);
    return path && (display === "render" || rendersByType(path)) ? [path] : [];
  });
}

export function sentToRender(
  watched: Set<string>,
  tools: Readonly<Record<string, ToolCall>>,
  cwd: string,
): string[] {
  const out: string[] = [];
  for (const tool of Object.values(tools)) {
    if (tool.name !== SEND_FILES_TOOL) continue;
    if (UNFINISHED.has(tool.status)) {
      watched.add(tool.id);
      continue;
    }
    if (!watched.delete(tool.id)) continue;
    for (const path of filesToRender(tool, cwd)) if (!out.includes(path)) out.push(path);
  }
  return out;
}

function showSentFile(workspaceId: string, tabId: string, path: string, inside: boolean): void {
  if (isAgentViewShown()) placeLocalFile(workspaceId, tabId, path, inside, undefined, false);
  else openFileBeside(workspaceId, tabId, path, { split: true, inside });
}

export function useRenderSentFiles({
  workspaceId,
  tabId,
  cwd,
  rootPath,
  tools,
  visible,
}: {
  workspaceId: string;
  tabId: string;
  cwd: string;
  rootPath: string;
  tools: Readonly<Record<string, ToolCall>>;
  visible: boolean;
}): void {
  const watched = useRef(new Set<string>());
  useEffect(() => {
    const files = sentToRender(watched.current, tools, cwd);
    if (!visible) return;
    for (const path of files) showSentFile(workspaceId, tabId, path, isUnder(path, rootPath));
  }, [tools, cwd, visible, workspaceId, tabId, rootPath]);
}
