type Message = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export class WorkingChats {
  private readonly work = new Map<string, Set<string>>();

  count(): number {
    return this.work.size;
  }

  stopped(workspaceId: string, tabId: string): void {
    this.work.delete(`${workspaceId}:${tabId}`);
  }

  forgetWorkspace(workspaceId: string): void {
    for (const key of this.work.keys())
      if (key.startsWith(`${workspaceId}:`)) this.work.delete(key);
  }

  heard(workspaceId: string, tabId: string, message: Message): void {
    const key = `${workspaceId}:${tabId}`;
    const change = workChange(message);
    if (!change) return;
    const work = this.work.get(key) ?? new Set();
    if (change.working) work.add(change.id);
    else work.delete(change.id);
    if (work.size > 0) this.work.set(key, work);
    else this.work.delete(key);
  }
}

function workChange(message: Message): { id: string; working: boolean } | undefined {
  if (message.method === "turn/started" || message.method === "turn/completed") {
    const { threadId } = (message.params ?? {}) as Message;
    return { id: `thread:${text(threadId)}`, working: message.method === "turn/started" };
  }
  if (message.type === "system") {
    const id = `task:${text(message.task_id)}`;
    if (message.subtype === "task_started") return { id, working: true };
    if (message.subtype === "task_notification") return { id, working: false };
    return undefined;
  }
  if (message.type === "result") return { id: "turn", working: false };
  if (message.type !== "assistant" && message.type !== "stream_event") return undefined;
  return message.parent_tool_use_id ? undefined : { id: "turn", working: true };
}
