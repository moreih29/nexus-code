import { withoutRelayHeader } from "../../../../shared/chat/relay";
import type { AssistantBlock, ChatModel } from "../model";
import type { Draft } from "../model-draft";
import { pushNotice } from "../notices";
import { num, type Rec, rec, str } from "../values";
import { userContent } from "./stream-control";
import { time } from "./stream-model";
import { applyGoalCommand, isApiErrorMessage, takeLimitParams } from "./stream-user";

export function applyAssistant(
  draft: Draft,
  message: Rec,
  seq: number,
  at: number | undefined,
): void {
  const m = draft.next;
  const body = rec(message.message);
  const content = Array.isArray(body?.content) ? body.content : [];
  const parent = str(message.parent_tool_use_id) ?? null;
  const messageId = str(body?.id) ?? `m${seq}`;
  const when = time(message.timestamp) ?? at;
  if (!parent && applyGoalCommand(draft, message, content, seq, when)) return;

  if (!parent && isApiErrorMessage(message)) {
    const detail = userContent(content).text.trim();
    takeLimitParams(m, message);
    pushNotice(draft, {
      key: `n${seq}`,
      code: "error",
      detail: detail || str(message.error) || "API error",
      at: when,
    });
    return;
  }

  const blocks: AssistantBlock[] = [];
  for (const raw of content) {
    const block = rec(raw);
    if (!block) continue;
    if (block.type === "text") {
      const text = str(block.text) ?? "";
      if (text) blocks.push({ type: "text", text });
    } else if (block.type === "thinking") {
      const text = str(block.thinking) ?? "";
      if (text) blocks.push({ type: "thinking", text });
    } else if (block.type === "tool_use") {
      const id = str(block.id);
      if (!id) continue;
      const name = str(block.name) ?? "";
      draft.setTool(id, (prev) => ({
        id,
        name,
        input: block.input ?? {},
        status: prev && prev.status !== "streaming" ? prev.status : "running",
        result: prev?.result,
        parentToolUseId: parent,
      }));
      blocks.push({ type: "tool", toolUseId: id });
    }
  }
  if (parent) {
    if (blocks.length > 0)
      pushAgentBlocks(draft, parent, messageId, str(message.uuid), blocks, when, seq);
    return;
  }

  takeContextTokens(m, body?.usage);
  if (m.streaming && m.streaming.messageId === messageId)
    m.streaming = { ...m.streaming, blocks: {} };
  if (blocks.length === 0) return;

  if (draft.matchSentInputs && m.process === "running" && !m.turn) {
    m.running = true;
    m.turn = { id: `claude-${seq}`, startedAt: when, outputTokens: 0, thinkingTokens: 0 };
  }
  const items = m.items;
  for (let i = items.length - 1; i >= 0 && i >= items.length - 8; i--) {
    const item = items[i];
    if (item.kind === "assistant" && item.messageId === messageId) {
      draft.replaceItem(i, {
        ...item,
        blocks: [...item.blocks, ...blocks],
        uuid: str(message.uuid) ?? item.uuid,
      });
      return;
    }
    if (item.kind === "user") break;
  }
  draft.push({
    kind: "assistant",
    key: `a${seq}`,
    messageId,
    ...(m.turn?.id ? { turnId: m.turn.id } : {}),
    uuid: str(message.uuid),
    blocks,
    at: when,
  });
}

function contextTokensOf(usage: unknown): number | undefined {
  const u = rec(usage);
  if (!u) return undefined;
  const tokens =
    (num(u.input_tokens) ?? 0) +
    (num(u.cache_creation_input_tokens) ?? 0) +
    (num(u.cache_read_input_tokens) ?? 0);
  return tokens > 0 ? tokens : undefined;
}

export function withContextTokens(usage: unknown, tokens: number): unknown {
  const body = rec(usage);
  if (!body || typeof body.totalTokens !== "number" || body.totalTokens === tokens) return usage;
  const grew = tokens - body.totalTokens;
  const max = num(body.maxTokens) ?? 0;
  return {
    ...body,
    totalTokens: tokens,
    ...(max > 0 ? { percentage: Math.round((tokens / max) * 100) } : {}),
    ...(Array.isArray(body.categories)
      ? {
          categories: body.categories.map((raw) => {
            const category = rec(raw);
            const free = category?.kind === "free" ? num(category.tokens) : undefined;
            return free === undefined ? raw : { ...category, tokens: Math.max(0, free - grew) };
          }),
        }
      : {}),
  };
}

export function mainCallContextTokens(message: unknown): number | undefined {
  const line = rec(message);
  if (!line || line.parent_tool_use_id) return undefined;
  if (line.type === "assistant") return contextTokensOf(rec(line.message)?.usage);
  if (line.type !== "stream_event") return undefined;
  const event = rec(line.event);
  return event?.type === "message_start" ? contextTokensOf(rec(event.message)?.usage) : undefined;
}

export function takeContextTokens(m: ChatModel, usage: unknown): void {
  const tokens = contextTokensOf(usage);
  if (tokens !== undefined && m.contextUsage !== undefined) {
    m.contextUsage = withContextTokens(m.contextUsage, tokens);
  }
}

function pushAgentBlocks(
  draft: Draft,
  parent: string,
  messageId: string,
  uuid: string | undefined,
  blocks: AssistantBlock[],
  at: number | undefined,
  seq: number,
): void {
  const m = draft.next;
  const items = m.agentItems[parent] ?? [];
  const last = items[items.length - 1];
  const next =
    last && last.messageId === messageId
      ? [
          ...items.slice(0, -1),
          { ...last, blocks: [...last.blocks, ...blocks], uuid: uuid ?? last.uuid },
        ]
      : [...items, { kind: "assistant" as const, key: `a${seq}`, messageId, uuid, blocks, at }];
  m.agentItems = { ...m.agentItems, [parent]: next };
}

export function isCommandOutput(text: string): boolean {
  return text.startsWith("<local-command-stdout>") || text.startsWith("<local-command-stderr>");
}

export function typedCommand(text: string): string | null {
  const said = withoutRelayHeader(text);
  const name = /^\s*<command-name>([^<]*)<\/command-name>/.exec(said)?.[1]?.trim();
  if (!name) return null;
  const args = /<command-args>([^<]*)<\/command-args>/.exec(said)?.[1]?.trim();
  const typed = name.startsWith("/") ? name : `/${name}`;
  return text.slice(0, text.length - said.length) + (args ? `${typed} ${args}` : typed);
}
