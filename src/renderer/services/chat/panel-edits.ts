import { slashWindowsPath } from "../../../shared/fs/relative-path";
import type { ToolCall } from "./model";

import { rec, str } from "./panel-values";

export interface TodoItem {
  id: string;
  content: string;
  status: string;
}

export function todosOf(tools: Record<string, ToolCall>): TodoItem[] {
  let todos: TodoItem[] = [];
  for (const tool of Object.values(tools)) {
    if (tool.parentToolUseId || tool.status === "denied") continue;
    const input = rec(tool.input) ?? {};
    if (tool.name === "TodoWrite" && Array.isArray(input.todos)) {
      todos = input.todos.flatMap((raw, i) => {
        const todo = rec(raw);
        const content = str(todo?.content);
        return todo && content
          ? [{ id: str(todo.id) ?? String(i + 1), content, status: str(todo.status) ?? "pending" }]
          : [];
      });
    } else if (tool.name === "TaskCreate" && tool.status === "done") {
      const created = rec(rec(tool.result?.structured)?.task);
      const id = str(created?.id);
      const content = str(created?.subject) ?? str(input.subject);
      if (id && content) todos = [...todos, { id, content, status: "pending" }];
    } else if (tool.name === "TaskUpdate" && tool.status === "done") {
      const id = str(input.taskId);
      const status = str(input.status);
      const subject = str(input.subject);
      if (status === "deleted") todos = todos.filter((t) => t.id !== id);
      else {
        todos = todos.map((t) =>
          t.id === id ? { ...t, status: status ?? t.status, content: subject ?? t.content } : t,
        );
      }
    }
  }
  return todos;
}

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

export interface ChangedFile {
  path: string;
  rawPath?: string;
  added: number;
  removed: number;
  created: boolean;
  before?: string | null;
  toolUseIds: string[];
}

export function changedFilesOf(tools: Record<string, ToolCall>): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  for (const tool of Object.values(tools)) {
    if (!EDIT_TOOLS.has(tool.name) || tool.status !== "done") continue;
    const input = rec(tool.input) ?? {};
    const named = str(input.file_path) ?? str(input.notebook_path);
    if (!named) continue;
    const path = slashWindowsPath(named);
    const structured = rec(tool.result?.structured);
    const file = files.get(path) ?? {
      path,
      ...(named !== path ? { rawPath: named } : {}),
      added: 0,
      removed: 0,
      created: false,
      toolUseIds: [],
    };
    file.toolUseIds.push(tool.id);
    if (file.toolUseIds.length === 1) {
      const original = structured?.originalFile;
      if (structured?.type === "create") file.before = null;
      else if (typeof original === "string") file.before = original;
    }
    if (structured?.type === "create") {
      file.created = file.toolUseIds.length === 1 || file.created;
      file.added += lineCount(str(input.content) ?? "");
    } else {
      const { added, removed } = patchCounts(structured?.structuredPatch);
      file.added += added;
      file.removed += removed;
    }
    files.set(path, file);
  }
  return [...files.values()];
}

export function editCounts(tool: ToolCall): { added: number; removed: number } | undefined {
  if (!EDIT_TOOLS.has(tool.name) || tool.status !== "done") return undefined;
  const structured = rec(tool.result?.structured);
  if (structured?.type === "create") {
    return { added: lineCount(str(rec(tool.input)?.content) ?? ""), removed: 0 };
  }
  return patchCounts(structured?.structuredPatch);
}

function lineCount(text: string): number {
  if (!text) return 0;
  const lines = text.split("\n");
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

function patchCounts(patch: unknown): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  if (!Array.isArray(patch)) return { added, removed };
  for (const raw of patch) {
    const lines = rec(raw)?.lines;
    if (!Array.isArray(lines)) continue;
    for (const line of lines) {
      if (typeof line !== "string") continue;
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
    }
  }
  return { added, removed };
}
