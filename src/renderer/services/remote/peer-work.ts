import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ChatPanel,
  type ChatWorkKind,
  MAX_READ_ITEMS,
  type ViewAgentRow,
  type ViewTask,
} from "../../../../packages/remote-protocol/src";
import { ipcCallResult } from "../../ipc/client";
import type { AgentRow } from "../chat/panel";
import type { PeerChatRef } from "./peer-mcp";

export interface KeptWork {
  tasks: readonly ViewTask[];
  agents: readonly ViewAgentRow[];
}

export const NO_WORK: KeptWork = { tasks: [], agents: [] };

export interface RestOfWork {
  missing: Readonly<Record<ChatWorkKind, number>>;
  load(kind: ChatWorkKind): Promise<void>;
}

function joined<T extends { status: string }>(
  kept: readonly T[],
  now: readonly T[],
  total: number,
  idOf: (item: T) => string,
): readonly T[] {
  const told = new Set(now.map(idOf));
  const older = kept.filter((item) => item.status !== "running" && !told.has(idOf(item)));
  return older.length + now.length > total ? now : [...older, ...now];
}

const taskId = (task: ViewTask) => task.taskId;
const agentId = (agent: ViewAgentRow) => agent.toolUseId;

export function keepWork(kept: KeptWork, panel: ChatPanel | undefined): KeptWork {
  if (!panel) return NO_WORK;
  return {
    tasks: joined(kept.tasks, panel.tasks, panel.tasksTotal ?? panel.tasks.length, taskId),
    agents: joined(kept.agents, panel.agents, panel.agentsTotal ?? panel.agents.length, agentId),
  };
}

export function addWork(kept: KeptWork, read: KeptWork): KeptWork {
  const add = <T>(was: readonly T[], more: readonly T[], idOf: (item: T) => string) => {
    const known = new Set(was.map(idOf));
    return [...more.filter((item) => !known.has(idOf(item))), ...was];
  };
  return {
    tasks: add(kept.tasks, read.tasks, taskId),
    agents: add(kept.agents, read.agents, agentId),
  };
}

export function missingWork(
  kept: KeptWork,
  panel: ChatPanel | undefined,
): Record<ChatWorkKind, number> {
  return {
    tasks: Math.max(0, (panel?.tasksTotal ?? 0) - kept.tasks.length),
    agents: Math.max(0, (panel?.agentsTotal ?? 0) - kept.agents.length),
  };
}

export function taskOpener(
  panel: ChatPanel | undefined,
  rest: RestOfWork,
  { taskId }: { taskId: string },
  open: (taskId: string) => void,
): (() => void) | undefined {
  if (panel?.tasks.some((task) => task.taskId === taskId)) return () => open(taskId);
  return rest.missing.tasks > 0
    ? () => void rest.load("tasks").then(() => open(taskId))
    : undefined;
}

export function hiddenAgents(
  rest: RestOfWork | undefined,
  panel: ChatPanel | undefined,
  shown: readonly AgentRow[],
): number {
  if (!rest?.missing.agents) return 0;
  const told = new Set(panel?.agents.map(agentId));
  const known = shown.filter((agent) => !agent.run && !told.has(agent.toolUseId));
  return Math.max(0, rest.missing.agents - known.length);
}

export async function readRestOfWork(
  ref: PeerChatRef,
  kind: ChatWorkKind,
  add: (read: KeptWork) => boolean,
): Promise<void> {
  let before: number | undefined;
  for (;;) {
    const result = await ipcCallResult("remote", "peerChatWork", {
      ...ref,
      kind,
      limit: MAX_READ_ITEMS,
      ...(before !== undefined ? { before } : {}),
    });
    if (!result.ok || !add(result.value)) return;
    const { start } = result.value;
    if (start <= 0 || (before !== undefined && start >= before)) return;
    before = start;
  }
}

export function usePeerWork(
  ref: PeerChatRef,
  panel: ChatPanel | undefined,
): { panel: ChatPanel | undefined; rest: RestOfWork } {
  const { deviceId, workspaceId, tabId } = ref;
  const scope = JSON.stringify([deviceId, workspaceId, tabId, panel?.session?.id]);
  const kept = useRef({ scope, work: NO_WORK });
  const latest = useRef(panel);
  latest.current = panel;
  const loading = useRef(new Map<string, Promise<void>>());
  const [added, setAdded] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: again once more of it was read
  const work = useMemo(() => {
    const before = kept.current.scope === scope ? kept.current.work : NO_WORK;
    kept.current = { scope, work: keepWork(before, panel) };
    return kept.current.work;
  }, [scope, panel, added]);
  const load = useCallback(
    (kind: ChatWorkKind) => {
      const key = `${kind}:${scope}`;
      const busy = loading.current.get(key);
      if (busy) return busy;
      const reading = readRestOfWork({ deviceId, workspaceId, tabId }, kind, (read) => {
        if (kept.current.scope !== scope) return false;
        kept.current = { scope, work: addWork(kept.current.work, read) };
        setAdded((n) => n + 1);
        return missingWork(kept.current.work, latest.current)[kind] > 0;
      }).finally(() => loading.current.delete(key));
      loading.current.set(key, reading);
      return reading;
    },
    [scope, deviceId, workspaceId, tabId],
  );
  return useMemo(
    () => ({
      panel: panel && { ...panel, tasks: [...work.tasks], agents: [...work.agents] },
      rest: { missing: missingWork(work, panel), load },
    }),
    [panel, work, load],
  );
}

export function usePeerAgentPrompt(
  ref: PeerChatRef,
  agent: AgentRow | undefined,
  panel: ChatPanel | undefined,
): AgentRow | undefined {
  const { deviceId, workspaceId, tabId } = ref;
  const [read, setRead] = useState<{ id: string; prompt: string } | null>(null);
  const id =
    agent && !agent.run && !agent.prompt && panel?.agentsTotal !== undefined
      ? agent.toolUseId
      : undefined;
  useEffect(() => {
    if (id === undefined) return;
    let live = true;
    void ipcCallResult("remote", "peerChatWorkItem", {
      deviceId,
      workspaceId,
      tabId,
      kind: "agents",
      id,
    }).then((result) => {
      const prompt = result.ok ? result.value.agent?.prompt : undefined;
      if (live && prompt) setRead({ id, prompt });
    });
    return () => {
      live = false;
    };
  }, [deviceId, workspaceId, tabId, id]);
  return useMemo(
    () => (agent && read && read.id === id ? { ...agent, prompt: read.prompt } : agent),
    [agent, read, id],
  );
}
