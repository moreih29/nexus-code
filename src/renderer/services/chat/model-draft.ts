import { terminalText } from "../editor/preview/notebook";
import { PROGRAM_EXITED } from "./failure-text";
import type { ChatItem, ChatModel, ResultInfo, TaskInfo, ToolCall } from "./model";
import { pushNotice } from "./notices";

export type Rec = Record<string, unknown>;

export function rec(value: unknown): Rec | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export class Draft<M extends ChatModel = ChatModel> {
  readonly next: M;
  private itemsCopied = false;
  private toolsCopied = false;

  constructor(
    prev: M,
    readonly matchSentInputs = true,
  ) {
    this.next = { ...prev };
  }

  items(): ChatItem[] {
    if (!this.itemsCopied) {
      this.next.items = [...this.next.items];
      this.itemsCopied = true;
    }
    return this.next.items;
  }

  setTool(id: string, update: (prev: ToolCall | undefined) => ToolCall): void {
    if (!this.toolsCopied) {
      this.next.tools = { ...this.next.tools };
      this.toolsCopied = true;
    }
    this.next.tools[id] = update(this.next.tools[id]);
  }

  push(item: ChatItem): void {
    this.items().push(item);
  }

  replaceItem(index: number, item: ChatItem): void {
    this.items()[index] = item;
  }

  removeItem(index: number): void {
    this.items().splice(index, 1);
  }
}

export function applySys(draft: Draft, message: Rec, seq: number, at: number | undefined): void {
  const m = draft.next;
  switch (message.event) {
    case "start":
      if (m.process === "none" && m.items.length === 0) m.resumed = message.resumed === true;
      if (message.connectionChanged === true) {
        pushNotice(draft, { key: `n${seq}`, code: "connection_restarted", at });
        m.init = undefined;
        m.slashCommands = undefined;
        m.model = undefined;
        m.chosenModel = undefined;
        m.effort = undefined;
        m.contextUsage = undefined;
      } else if (m.process === "exited")
        pushNotice(draft, { key: `n${seq}`, code: "restarted", at });
      m.process = "running";
      m.confirmedPermissionMode = undefined;
      m.processCostUsd = 0;
      m.exit = undefined;
      m.outgoing = {};
      m.permissions = [];
      stopTurn(m);
      return;
    case "exit": {
      const code = num(message.code) ?? null;
      const signal = str(message.signal);
      const stderr = str(message.stderrTail);
      const stderrTail = stderr === undefined ? undefined : terminalText(stderr);
      m.process = "exited";
      m.confirmedPermissionMode = undefined;
      finishSubmittedTurn(draft, m.turn?.id, PROGRAM_EXITED);
      m.exit = { code, ...(signal ? { signal } : {}), ...(stderrTail ? { stderrTail } : {}) };
      stopTurn(m);
      m.permissions = [];
      m.outgoing = {};
      stopRunningTools(draft);
      stopRunningTasks(draft, at);
      pushNotice(draft, { key: `n${seq}`, code: "exited", detail: stderrTail, at });
      return;
    }
    case "dropped":
      m.confirmedPermissionMode = undefined;
      pushNotice(draft, { key: `n${seq}`, code: "dropped", at });
      return;
  }
}

export function stopRunningTasks(draft: Draft, at: number | undefined): void {
  const m = draft.next;
  let tasks: Record<string, TaskInfo> | null = null;
  for (const task of Object.values(m.tasks)) {
    if (task.status !== "running") continue;
    tasks ??= { ...m.tasks };
    tasks[task.taskId] = { ...task, status: "stopped", endedAt: task.endedAt ?? at };
  }
  if (tasks) m.tasks = tasks;
}

export function finishSubmittedTurn(
  draft: Draft,
  turnId: string | undefined,
  error?: string,
): void {
  if (!turnId) return;
  const items = draft.next.items;
  const turnResult = error ? { error } : {};
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.kind !== "user" || item.state !== "taken") continue;
    if (item.turnId === turnId) draft.replaceItem(index, { ...item, turnResult });
    else if (item.turnResult) break;
  }
}

export function stopTurn(model: ChatModel): void {
  model.running = false;
  model.turn = null;
  model.streaming = null;
  clearInterrupt(model);
}

export function endTurn(draft: Draft, result: ResultInfo, key: string): void {
  const { error, ...rest } = result;
  const failed = result.outcome === "error";
  draft.next.lastResult = { ...rest, ...(failed ? { error } : {}) };
  if (failed) pushNotice(draft, { key, code: "error", detail: error, at: result.at });
  finishSubmittedTurn(draft, result.turnId, failed ? error : undefined);
}

export function clearInterrupt(model: ChatModel, requestId?: string): void {
  if (requestId !== undefined && model.interruptRequestId !== requestId) return;
  model.interrupting = false;
  model.interruptRequestId = undefined;
}

export function stopRunningTools(
  draft: Draft,
  isForeground: (tool: ToolCall) => boolean = () => true,
): void {
  for (const tool of Object.values(draft.next.tools)) {
    if ((tool.status === "running" || tool.status === "streaming") && isForeground(tool)) {
      draft.setTool(tool.id, (t) => ({ ...(t as ToolCall), status: "stopped" }));
    }
  }
}
