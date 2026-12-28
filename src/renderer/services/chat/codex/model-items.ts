import type { AssistantBlock, AssistantItem, ImageBlock, ToolCall, UserItem } from "../model";
import { clearInterrupt } from "../model-draft";
import { pushNotice } from "../notices";
import { num, rec, str } from "../values";
import type { CodexDraft, CodexModel, Rec } from "./model";
import { hunksOf, shellName, shownCommand, userInputOf, withoutMoveTail } from "./model-requests";
import { applyNativeAgent } from "./model-responses";

export function applyItem(
  draft: CodexDraft,
  turnId: string,
  item: Rec,
  phase: "started" | "completed",
  tag: string,
  at: number | undefined,
  discoverAgents = true,
): boolean | undefined {
  const m = draft.next;
  const id = str(item.id);
  if (!id) return;
  switch (item.type) {
    case "userMessage": {
      if (m.items.some((i) => i.kind === "user" && i.uuid === id)) return;
      const clientId = str(item.clientId);
      if (clientId && takeUser(draft, `u-${clientId}`, id, turnId)) return;
      if (m.reviewTurn === turnId) return;
      const index = m.items.findIndex(
        (i) => i.kind === "user" && i.key.startsWith("u-") && i.uuid === undefined,
      );
      if (!clientId && index >= 0) {
        const sent = m.items[index] as UserItem;
        draft.replaceItem(index, {
          ...sent,
          state: "taken",
          uuid: id,
          ...(turnId ? { turnId } : {}),
        });
        return;
      }
      const { text, images } = userInputOf(item.content);
      draft.push({
        kind: "user",
        key: clientId?.startsWith("peer-") ? `u-${clientId}` : `u${tag}`,
        uuid: id,
        text,
        images,
        state: "taken",
        ...(turnId ? { turnId } : {}),
        at,
      });
      return;
    }
    case "agentMessage":
    case "plan": {
      const text = str(item.text) ?? "";
      if (phase === "completed" && text) setText(draft, id, "text", text, turnId, tag, at);
      return;
    }
    case "reasoning": {
      const text = reasoningText(item);
      if (phase === "completed" && text) setText(draft, id, "thinking", text, turnId, tag, at);
      return;
    }
    case "contextCompaction":
      if (m.turn && m.turnId === turnId) {
        if (phase === "started") m.turn = { ...m.turn, status: "compacting" };
        else if (m.turn.status === "compacting") m.turn = { ...m.turn, status: undefined };
      }
      if (phase === "completed") pushNotice(draft, { key: `n${tag}`, code: "compacted", at });
      return;
    case "enteredReviewMode":
      m.reviewTurn = turnId;
      if (!m.items.some((i) => i.key === `r${id}`)) {
        pushNotice(draft, { key: `r${id}`, code: "review", detail: str(item.review), at });
      }
      return;
  }
  if (discoverAgents) applyNativeAgentItem(m, item, at);
  const tools = codexItemTools(item, id, phase);
  if (!tools) return;
  const ran =
    item.status !== "declined" && !tools.some((tool) => m.tools[tool.id]?.status === "denied");
  for (const tool of tools) {
    const known = m.tools[tool.id];
    draft.setTool(tool.id, (prev) => mergeTool(prev, tool));
    if (!known) addBlock(draft, turnId, { type: "tool", toolUseId: tool.id }, tag, at);
  }
  return ran;
}

function applyNativeAgentItem(m: CodexModel, item: Rec, at: number | undefined): void {
  if (item.type === "subAgentActivity") {
    const id = str(item.agentThreadId);
    const status =
      item.kind === "completed" ? "completed" : item.kind === "interrupted" ? "stopped" : "running";
    if (id && id !== m.threadId) applyNativeAgent(m, id, {}, status, undefined, at);
  }
  if (item.type !== "collabAgentToolCall" || !Array.isArray(item.receiverThreadIds)) return;
  if (item.senderThreadId && item.senderThreadId !== m.threadId) return;
  for (const id of item.receiverThreadIds) {
    if (typeof id !== "string" || id === m.threadId) continue;
    const state = str(rec(rec(item.agentsStates)?.[id])?.status);
    const status =
      state === "completed"
        ? "completed"
        : state === "errored"
          ? "failed"
          : state === "interrupted" || state === "shutdown"
            ? "stopped"
            : state === "pendingInit" || state === "running" || item.tool === "spawnAgent"
              ? "running"
              : undefined;
    applyNativeAgent(
      m,
      id,
      {},
      status,
      item.tool === "spawnAgent" ? str(item.prompt) : undefined,
      at,
    );
  }
}

function mergeTool(prev: ToolCall | undefined, next: ToolCall): ToolCall {
  if (!prev) return next;
  return {
    ...next,
    status: prev.status === "denied" && next.status !== "done" ? "denied" : next.status,
    result: next.result ?? prev.result,
  };
}

export function enterTurn(m: CodexModel, turnId: string): void {
  if (turnId !== m.turnId) {
    clearInterrupt(m);
    m.blocks = {};
    m.toolCompletedSeq = undefined;
  }
  m.turnId = turnId;
  if (m.turn && m.turn.id !== turnId) m.turn = { ...m.turn, id: turnId };
}

export function takeUser(
  draft: CodexDraft,
  key: string,
  uuid: string | undefined,
  turnId: string | undefined,
): boolean {
  const items = draft.next.items;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== "user" || item.key !== key) continue;
    draft.replaceItem(i, {
      ...item,
      state: "taken",
      ...(uuid ? { uuid } : {}),
      ...(turnId ? { turnId } : {}),
    });
    return true;
  }
  return false;
}

function assistantIndex(draft: CodexDraft, turnId: string, tag: string, at: number | undefined) {
  const items = draft.next.items;
  const last = items.at(-1);
  if (last?.kind === "assistant" && last.messageId === turnId) return items.length - 1;
  draft.push({
    kind: "assistant",
    key: `a${tag}`,
    messageId: turnId,
    ...(turnId ? { turnId } : {}),
    blocks: [],
    at,
  });
  return draft.next.items.length - 1;
}

function addBlock(
  draft: CodexDraft,
  turnId: string,
  block: AssistantBlock,
  tag: string,
  at: number | undefined,
): { key: string; index: number } {
  const index = assistantIndex(draft, turnId, tag, at);
  const item = draft.next.items[index] as AssistantItem;
  draft.replaceItem(index, { ...item, blocks: [...item.blocks, block] });
  return { key: item.key, index: item.blocks.length };
}

function textBlock(
  draft: CodexDraft,
  itemId: string,
  type: "text" | "thinking",
  turnId: string,
  tag: string,
  at: number | undefined,
): { index: number; item: AssistantItem; block: number } | null {
  const m = draft.next;
  let where = m.blocks[itemId];
  if (!where) {
    if (!turnId) return null;
    where = addBlock(draft, turnId, { type, text: "" }, tag, at);
    m.blocks = { ...m.blocks, [itemId]: where };
  }
  for (let i = m.items.length - 1; i >= 0; i--) {
    const item = m.items[i];
    if (item.kind === "assistant" && item.key === where.key) {
      return { index: i, item, block: where.index };
    }
  }
  return null;
}

function updateText(
  draft: CodexDraft,
  itemId: string,
  type: "text" | "thinking",
  turnId: string,
  tag: string,
  at: number | undefined,
  update: (text: string) => string,
): void {
  const found = textBlock(draft, itemId, type, turnId, tag, at);
  if (!found) return;
  const blocks = [...found.item.blocks];
  const block = blocks[found.block];
  if (!block || block.type === "tool") return;
  blocks[found.block] = { ...block, text: update(block.text) };
  draft.replaceItem(found.index, { ...found.item, blocks });
}

export function appendText(
  draft: CodexDraft,
  itemId: string,
  type: "text" | "thinking",
  delta: string,
  turnId: string,
  tag: string,
  at: number | undefined,
): void {
  updateText(draft, itemId, type, turnId, tag, at, (text) => text + delta);
}

function setText(
  draft: CodexDraft,
  itemId: string,
  type: "text" | "thinking",
  text: string,
  turnId: string,
  tag: string,
  at: number | undefined,
): void {
  updateText(draft, itemId, type, turnId, tag, at, () => text);
}

function reasoningText(item: Rec): string {
  const parts = (value: unknown) =>
    Array.isArray(value) ? value.filter((p): p is string => typeof p === "string" && p !== "") : [];
  const summary = parts(item.summary);
  return (summary.length > 0 ? summary : parts(item.content)).join("\n\n");
}

export function codexItemTools(
  item: Rec,
  id: string,
  phase: "started" | "completed",
): ToolCall[] | null {
  const base = { parentToolUseId: null, status: callStatus(item.status, phase) };
  switch (item.type) {
    case "commandExecution": {
      const output = str(item.aggregatedOutput);
      const exitCode = num(item.exitCode);
      const failed = base.status === "done" && exitCode !== undefined && exitCode !== 0;
      return [
        {
          ...base,
          id,
          name: "Bash",
          displayName: shellName(str(item.command) ?? ""),
          input: { command: shownCommand(str(item.command) ?? ""), cwd: str(item.cwd) },
          status: failed ? "error" : base.status,
          ...(output !== undefined || phase === "completed"
            ? { result: outputResult(output ?? "", failed || base.status === "error") }
            : {}),
        },
      ];
    }
    case "fileChange": {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      return changes.flatMap((raw, i) => {
        const change = rec(raw);
        const path = str(change?.path);
        if (!change || !path) return [];
        const kind = str(rec(change.kind)?.type);
        const movedTo = kind === "update" ? str(rec(change.kind)?.move_path) : undefined;
        const diff = str(change.diff) ?? "";
        const structuredPatch = hunksOf(movedTo ? withoutMoveTail(diff) : diff, kind);
        return [
          {
            ...base,
            id: `${id}:${i}`,
            name: kind === "add" ? "Write" : kind === "delete" ? "Delete" : "Edit",
            input: movedTo ? { file_path: movedTo, moved_from: path } : { file_path: path },
            result: {
              text: "",
              isError: base.status === "error",
              structured: { structuredPatch, ...(kind === "add" ? { type: "create" } : {}) },
              images: [],
            },
          },
        ];
      });
    }
    case "mcpToolCall": {
      const error = str(rec(item.error)?.message);
      const content = rec(item.result)?.content;
      return [
        {
          ...base,
          id,
          name: `mcp__${str(item.server) ?? ""}__${str(item.tool) ?? ""}`,
          input: item.arguments ?? {},
          ...(error !== undefined || content !== undefined
            ? {
                result: {
                  text: error ?? contentText(content),
                  isError: error !== undefined,
                  images: [],
                },
              }
            : {}),
        },
      ];
    }
    case "dynamicToolCall": {
      const content = item.contentItems;
      return [
        {
          ...base,
          id,
          name: str(item.tool) ?? "tool",
          input: item.arguments ?? {},
          ...(Array.isArray(content)
            ? {
                result: {
                  text: contentText(content),
                  isError: item.success === false,
                  images: [],
                },
              }
            : {}),
        },
      ];
    }
    case "webSearch":
      return [{ ...base, id, name: "WebSearch", input: { query: str(item.query) ?? "" } }];
    case "imageView":
      return [{ ...base, id, name: "ViewImage", input: { file_path: str(item.path) ?? "" } }];
    case "collabAgentToolCall":
      return [
        {
          ...base,
          id,
          name: str(item.tool) ?? "agent",
          input: { prompt: str(item.prompt) ?? "" },
        },
      ];
  }
  return null;
}

function callStatus(status: unknown, phase: "started" | "completed"): ToolCall["status"] {
  switch (status) {
    case "inProgress":
      return phase === "completed" ? "done" : "running";
    case "completed":
      return "done";
    case "failed":
      return "error";
    case "declined":
      return "denied";
  }
  return phase === "completed" ? "done" : "running";
}

export function outputResult(text: string, isError: boolean) {
  return { text, isError, structured: { stdout: text }, images: [] as ImageBlock[] };
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((raw) => {
      const part = rec(raw);
      return str(part?.text) ?? "";
    })
    .filter((text) => text !== "")
    .join("\n");
}
