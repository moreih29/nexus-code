import { retryReasonOf } from "../api-errors";
import type { TaskInfo, ToolCall } from "../model";
import type { Draft } from "../model-draft";
import { pushNotice } from "../notices";
import { num, type Rec, rec, str } from "../values";

import { takeContextTokens } from "./stream-assistant";
import { applyTaskEnd } from "./stream-user";

export function applySystem(draft: Draft, message: Rec, seq: number, at: number | undefined): void {
  const m = draft.next;
  switch (message.subtype) {
    case "init": {
      m.sessionId = str(message.session_id) ?? m.sessionId;
      m.model = str(message.model) ?? m.model;
      if (typeof message.permissionMode === "string") {
        m.permissionMode = m.confirmedPermissionMode = message.permissionMode;
      }
      m.cwd = str(message.cwd) ?? m.cwd;
      m.version = str(message.claude_code_version) ?? m.version;
      if (Array.isArray(message.slash_commands)) {
        m.slashCommands = message.slash_commands.flatMap((raw) => {
          const name = str(raw);
          return name ? [{ name }] : [];
        });
      }
      return;
    }
    case "status": {
      const mode = str(message.permissionMode);
      if (mode) m.permissionMode = m.confirmedPermissionMode = mode;
      if (m.turn) m.turn = { ...m.turn, status: str(message.status) };
      return;
    }
    case "thinking_tokens": {
      const tokens = num(message.estimated_tokens);
      if (m.turn && tokens !== undefined) m.turn = { ...m.turn, thinkingTokens: tokens };
      return;
    }
    case "api_retry": {
      if (m.turn) {
        const status = num(message.error_status);
        m.turn = {
          ...m.turn,
          retry: {
            attempt: num(message.attempt) ?? 1,
            maxRetries: num(message.max_retries),
            delayMs: num(message.retry_delay_ms),
            ...(at === undefined ? {} : { at }),
            ...(status === undefined ? {} : { status }),
            reason: retryReasonOf(status, str(message.error)),
          },
        };
      }
      return;
    }
    case "compact_boundary":
      pushNotice(draft, { key: `n${seq}`, code: "compacted", at });
      return;
    case "task_started":
    case "task_progress":
    case "task_updated":
      applyTask(draft, message, at);
      return;
    case "task_notification":
      applyTask(draft, message, at);
      applyTaskEnd(draft, message, at);
      return;
    case "background_tasks_changed": {
      if (!Array.isArray(message.tasks)) return;
      for (const raw of message.tasks) {
        const task = rec(raw);
        const id = str(task?.task_id);
        if (!task || !id || m.tasks[id]) continue;
        m.tasks = {
          ...m.tasks,
          [id]: {
            taskId: id,
            type: str(task.task_type) ?? "",
            description: str(task.description) ?? "",
            status: "running",
            subagentType: str(task.subagent_type),
            backgrounded: true,
            startedAt: at,
          },
        };
      }
      return;
    }
  }
}

function applyTask(draft: Draft, message: Rec, at: number | undefined): void {
  const m = draft.next;
  const id = str(message.task_id);
  if (!id) return;
  const prev: TaskInfo = m.tasks[id] ?? {
    taskId: id,
    type: str(message.task_type) ?? "",
    description: "",
    status: "running",
    startedAt: at,
  };
  const next: TaskInfo = { ...prev };
  const set = <K extends keyof TaskInfo>(key: K, value: TaskInfo[K] | undefined) => {
    if (value !== undefined) next[key] = value;
  };
  set("type", str(message.task_type));
  if (message.subtype === "task_progress") set("activity", str(message.description));
  else set("description", str(message.description));
  set("toolUseId", str(message.tool_use_id));
  set("subagentType", str(message.subagent_type));
  set("prompt", str(message.prompt));
  if (typeof message.is_backgrounded === "boolean") next.backgrounded = message.is_backgrounded;
  set("lastToolName", str(message.last_tool_name));
  const usage = rec(message.usage);
  set("totalTokens", num(usage?.total_tokens));
  set("toolUses", num(usage?.tool_uses));
  set("durationMs", num(usage?.duration_ms));
  const patch = rec(message.patch);
  const status = str(patch?.status) ?? str(message.status);
  if (status) next.status = status;
  set("endedAt", num(patch?.end_time));
  if (message.subtype === "task_notification") {
    set("summary", str(message.summary));
    set("outputFile", str(message.output_file));
    if (next.endedAt === undefined) next.endedAt = at;
  }
  m.tasks = { ...m.tasks, [id]: next };
}

export function applyStreamEvent(draft: Draft, message: Rec): void {
  if (message.parent_tool_use_id) return;
  const event = rec(message.event);
  if (!event) return;
  const m = draft.next;
  switch (event.type) {
    case "message_start": {
      const id = str(rec(event.message)?.id) ?? "";
      m.streaming = { messageId: id, blocks: {} };
      takeContextTokens(m, rec(event.message)?.usage);
      if (m.turn) m.turn = { ...m.turn, status: undefined, retry: undefined };
      return;
    }
    case "content_block_start": {
      const index = num(event.index);
      const block = rec(event.content_block);
      if (!m.streaming || index === undefined || !block) return;
      const type = str(block.type);
      if (type === "text" || type === "thinking") {
        m.streaming = {
          ...m.streaming,
          blocks: { ...m.streaming.blocks, [index]: { type, text: "" } },
        };
      } else if (type === "tool_use") {
        const id = str(block.id);
        const name = str(block.name) ?? "";
        m.streaming = {
          ...m.streaming,
          blocks: { ...m.streaming.blocks, [index]: { type, text: "", toolUseId: id } },
        };
        if (id) {
          draft.setTool(
            id,
            (prev) =>
              prev ?? {
                id,
                name,
                input: {},
                partialInput: "",
                status: "streaming",
                parentToolUseId: null,
              },
          );
        }
      }
      return;
    }
    case "content_block_delta": {
      const index = num(event.index);
      const delta = rec(event.delta);
      if (!m.streaming || index === undefined || !delta) return;
      const block = m.streaming.blocks[index];
      if (!block) return;
      let piece: string | undefined;
      if (delta.type === "text_delta") piece = str(delta.text);
      else if (delta.type === "thinking_delta") piece = str(delta.thinking);
      else if (delta.type === "input_json_delta") piece = str(delta.partial_json);
      if (!piece) return;
      const nextBlock = { ...block, text: block.text + piece };
      m.streaming = { ...m.streaming, blocks: { ...m.streaming.blocks, [index]: nextBlock } };
      if (
        block.type === "tool_use" &&
        block.toolUseId &&
        m.tools[block.toolUseId]?.status === "streaming"
      ) {
        const id = block.toolUseId;
        draft.setTool(id, (t) => ({ ...(t as ToolCall), partialInput: nextBlock.text }));
      }
      if (block.type === "text" && m.turn) {
        m.turn = { ...m.turn, outputTokens: m.turn.outputTokens + Math.ceil(piece.length / 4) };
      }
      return;
    }
    case "message_delta": {
      const output = num(rec(event.usage)?.output_tokens);
      if (m.turn && output !== undefined) m.turn = { ...m.turn, outputTokens: output };
      return;
    }
    case "message_stop":
      m.streaming = null;
      return;
  }
}
