import i18next from "i18next";
import { showToast } from "../../components/ui/toast";
import { ipcCallResult, unwrapIpcResult } from "../../ipc/client";
import { copyText } from "../../utils/clipboard";
import {
  conversationMarkdown,
  copyIndex,
  exportFileName,
  exportRelPath,
  nthAnswer,
} from "./app-commands";
import type { ChatItem, ToolCall } from "./model";

export interface ConversationCommandContext {
  workspaceId: string;
  cwd: string;
  rootPath: string;
  items: readonly ChatItem[];
  tools: Readonly<Record<string, ToolCall>>;
  summarize: (tool: ToolCall) => string;
  openFileTab: (path: string) => void;
}

export function copyAnswer(items: readonly ChatItem[], args: string): void {
  const n = copyIndex(args);
  const text = n === null ? null : nthAnswer(items, n);
  if (text === null) {
    showToast({ kind: "warning", message: i18next.t("chat.commands.copy_none") });
    return;
  }
  copyText(text);
  showToast({ kind: "info", message: i18next.t("chat.commands.copied") });
}

export async function exportConversation(
  ctx: ConversationCommandContext,
  name: string,
  assistant: string,
): Promise<void> {
  const t = i18next.t.bind(i18next);
  const relPath = exportRelPath(
    name || exportFileName(ctx.items, new Date()),
    ctx.cwd,
    ctx.rootPath,
  );
  if (!relPath) {
    showToast({ kind: "error", message: t("chat.commands.export_bad_name") });
    return;
  }
  const content = conversationMarkdown(ctx.items, ctx.tools, ctx.summarize, {
    user: t("chat.commands.export_user"),
    assistant,
  });
  const result = unwrapIpcResult(
    await ipcCallResult("fs", "writeFile", {
      workspaceId: ctx.workspaceId,
      relPath,
      content,
      expected: { exists: false },
    }),
  );
  if (result.kind === "conflict") {
    showToast({ kind: "error", message: t("chat.commands.export_exists", { name: relPath }) });
    return;
  }
  ctx.openFileTab(`${ctx.rootPath.replace(/\/+$/, "")}/${relPath}`);
  showToast({ kind: "info", message: t("chat.commands.exported", { name: relPath }) });
}
