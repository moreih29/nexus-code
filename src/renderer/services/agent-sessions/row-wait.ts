import i18next from "i18next";
import type { RowWait } from "./rows";
import { isKnownTool } from "./tool-kinds";

export function waitText(wait: RowWait): string {
  if (wait.kind !== "permission") return wait.text;
  return wait.target ? `${wait.tool} ${wait.target}` : wait.tool;
}

export function waitMessage(wait: RowWait): string {
  return waitText(wait) || i18next.t(`common:agentList.wait.${wait.kind}`);
}

export function toldWait({ kind, text }: { kind: RowWait["kind"]; text: string }): RowWait {
  if (kind === "question") return { kind, text, count: 1 };
  if (kind === "plan") return { kind, text };
  const gap = text.indexOf(" ");
  const tool = text.slice(0, gap);
  return gap > 0 && isKnownTool(tool)
    ? { kind, tool, target: text.slice(gap + 1).trim() || undefined }
    : { kind, tool: text, target: undefined };
}
