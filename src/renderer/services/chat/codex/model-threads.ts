import { CODEX_GOAL_STATUSES, type CodexGoal, type CodexGoalStatus } from "../goal";
import type { AssistantItem, ChatItem, UserItem } from "../model";
import { Draft } from "../model-draft";
import { num, rec, str } from "../values";
import { collaborationSettingsOf } from "./collaboration";
import { codexHistoryAvailable, codexServerVersion } from "./history";
import {
  type CodexDraft,
  type CodexMode,
  type CodexModel,
  emptyCodexModel,
  type Rec,
} from "./model";
import { applyItem } from "./model-items";
import { applyNativeAgent } from "./model-responses";

export function codexThreadItems(result: unknown): ChatItem[] {
  const thread = rec(rec(result)?.thread);
  if (!thread) return [];
  const draft = new Draft(emptyCodexModel());
  applyThread(draft, { thread }, 0, false);
  return draft.next.items;
}

export function applyAgentTranscript(
  draft: CodexDraft,
  id: string,
  thread: Rec,
  seq: number,
): void {
  if (!Array.isArray(thread.turns)) return;
  const transcript = new Draft(emptyCodexModel());
  applyThread(transcript, { thread }, seq, false);
  const prefix = `codex-child:${id}:`;
  const items = transcript.next.items.map(
    (item): ChatItem =>
      item.kind === "assistant"
        ? {
            ...item,
            key: prefix + item.key,
            blocks: item.blocks.map((block) =>
              block.type === "tool" ? { ...block, toolUseId: prefix + block.toolUseId } : block,
            ),
          }
        : { ...item, key: prefix + item.key },
  );
  const m = draft.next;
  const prompt = items.find((item): item is UserItem => item.kind === "user");
  if (prompt?.text) applyNativeAgent(m, id, thread, undefined, prompt.text);
  m.nativeTranscripts = { ...m.nativeTranscripts, [id]: items };
  m.agentItems = {
    ...m.agentItems,
    [id]: items.filter((item): item is AssistantItem => item.kind === "assistant"),
  };
  for (const tool of Object.values(transcript.next.tools)) {
    const key = prefix + tool.id;
    draft.setTool(key, () => ({ ...tool, id: key, parentToolUseId: id }));
  }
}

export function nextGoal(
  prev: CodexGoal | null | undefined,
  raw: unknown,
  at: number | undefined,
): CodexGoal | null {
  const goal = rec(raw);
  const objective = str(goal?.objective);
  const status = str(goal?.status);
  if (!goal || !objective || !CODEX_GOAL_STATUSES.includes(status as CodexGoalStatus)) return null;
  const complete = status === "complete";
  const createdAt = num(goal.createdAt);
  const updatedAt = num(goal.updatedAt);
  return {
    objective,
    status: status as CodexGoalStatus,
    timeUsedSeconds: num(goal.timeUsedSeconds) ?? 0,
    usedAt: at,
    tokensUsed: num(goal.tokensUsed) ?? 0,
    tokenBudget: num(goal.tokenBudget) ?? null,
    createdAt: createdAt !== undefined ? createdAt * 1000 : undefined,
    updatedAt: updatedAt !== undefined ? updatedAt * 1000 : undefined,
    endedLive:
      complete &&
      prev !== undefined &&
      prev !== null &&
      prev.objective === objective &&
      (prev.status !== "complete" || prev.endedLive === true),
  };
}

export function applyThread(
  draft: CodexDraft,
  result: Rec,
  seq: number,
  discoverAgents = true,
): void {
  const m = draft.next;
  const thread = rec(result.thread);
  const id = str(thread?.id);
  if (id && id !== m.threadId) {
    m.collaborationMode = undefined;
    m.collaborationSettings = undefined;
    m.history = undefined;
  }
  m.threadId = id ?? m.threadId;
  m.threadName = str(thread?.name) ?? m.threadName;
  m.version = str(thread?.cliVersion) ?? m.version;
  m.cwd = str(result.cwd) ?? m.cwd;
  applySettings(m, {
    model: result.model,
    serviceTier: result.serviceTier,
    effort: result.reasoningEffort,
    sandbox: result.sandbox,
  });
  m.sandboxMode = result.sandbox === undefined ? undefined : (modeOf(result.sandbox) ?? null);
  m.confirmedPermissionMode = confirmedModeOf(result.sandbox, result.approvalPolicy);
  if (result.collaborationMode) applyCollaboration(m, result.collaborationMode);
  else if (m.collaborationMode === undefined) {
    applyCollaboration(m, {
      mode: "default",
      settings: { reasoning_effort: result.reasoningEffort ?? null, developer_instructions: null },
    });
  }
  applyTurns(draft, Array.isArray(thread?.turns) ? thread.turns : [], seq, discoverAgents);
}

export function applyTurns(
  draft: CodexDraft,
  turns: readonly unknown[],
  seq: number,
  discoverAgents: boolean,
): void {
  const m = draft.next;
  turns.forEach((raw, t) => {
    const turn = rec(raw);
    const turnId = str(turn?.id);
    if (!turn || !turnId || !Array.isArray(turn.items)) return;
    if (turn.items.some((item) => rec(item)?.type === "enteredReviewMode")) m.reviewTurn = turnId;
    const startedAt = num(turn.startedAt);
    const first = m.items.length;
    inStartOrder(turn.items).forEach(({ item, i }) => {
      const at = num(item.startedAtMs) ?? (startedAt !== undefined ? startedAt * 1000 : undefined);
      applyItem(draft, turnId, item, "completed", `${seq}.${t}.${i}`, at, discoverAgents);
    });
    if (["completed", "interrupted", "failed"].includes(String(turn.status)))
      markHistoryBoundary(draft, turnId, turn.status === "completed", first);
  });
}

export function codexThreadModel(thread: { id: string; turns: unknown[] }): CodexModel {
  const draft: CodexDraft = new Draft(emptyCodexModel());
  applyThread(draft, { thread }, 0, false);
  return draft.next;
}

export function markHistoryBoundary(
  draft: CodexDraft,
  turnId: string,
  completed: boolean,
  first = 0,
): void {
  if (!codexHistoryAvailable(codexServerVersion(draft.next, draft.installedVersion))) return;
  const items = draft.next.items;
  const prompt = items.findIndex(
    (item, i) => i >= first && item.kind === "user" && item.turnId === turnId,
  );
  const input = items[prompt];
  if (input?.kind === "user" && input.state === "taken" && !input.forkable) {
    draft.replaceItem(prompt, { ...input, forkable: true, rewindable: true });
  }
  if (!completed) return;
  const last = items.findLastIndex(
    (item, i) =>
      i >= first &&
      ((item.kind === "assistant" && item.messageId === turnId) ||
        (item.kind === "user" && item.turnId === turnId)),
  );
  const answer = items[last];
  if (answer?.kind === "assistant" && answer.blocks.at(-1)?.type === "text" && !answer.forkable) {
    draft.replaceItem(last, { ...answer, forkable: true });
  }
}

function inStartOrder(raw: unknown[]): { item: Rec; i: number }[] {
  const items = raw.flatMap((value, i) => {
    const item = rec(value);
    return item ? [{ item, i }] : [];
  });
  if (items.some(({ item }) => num(item.startedAtMs) === undefined)) return items;
  return items.sort((a, b) => (num(a.item.startedAtMs) ?? 0) - (num(b.item.startedAtMs) ?? 0));
}

export function applySettings(
  m: CodexModel,
  settings: { model: unknown; effort: unknown; sandbox: unknown; serviceTier?: unknown },
) {
  m.model = str(settings.model) ?? m.model;
  if (settings.serviceTier === null || typeof settings.serviceTier === "string")
    m.serviceTier = settings.serviceTier;
  m.effort = str(settings.effort) ?? m.effort;
  m.permissionMode = modeOf(settings.sandbox) ?? m.permissionMode;
}

export function applyCollaboration(m: CodexModel, value: unknown) {
  const collaboration = collaborationSettingsOf(value);
  if (!collaboration) return;
  const { mode, settings } = collaboration;
  m.collaborationMode = mode;
  m.collaborationSettings = { ...m.collaborationSettings, [mode]: settings };
  m.effort = settings.reasoning_effort ?? undefined;
}

export function rememberCollaborationEffort(m: CodexModel, effort: unknown) {
  const mode = m.collaborationMode;
  const previous = mode && m.collaborationSettings?.[mode];
  if (mode && previous && typeof effort === "string") {
    m.collaborationSettings = {
      ...m.collaborationSettings,
      [mode]: { ...previous, reasoning_effort: effort },
    };
  }
}

export function modeOf(sandbox: unknown): CodexMode | undefined {
  const kind = typeof sandbox === "string" ? sandbox : str(rec(sandbox)?.type);
  switch (kind) {
    case "readOnly":
    case "read-only":
      return "readOnly";
    case "workspaceWrite":
    case "workspace-write":
      return "auto";
    case "dangerFullAccess":
    case "danger-full-access":
      return "fullAccess";
  }
  return undefined;
}

export function confirmedModeOf(sandbox: unknown, approvalPolicy: unknown): CodexMode | undefined {
  const mode = modeOf(sandbox);
  return mode === "fullAccess" && approvalPolicy !== "never" ? undefined : mode;
}

export const OWN_THREAD_ONLY = new Set([
  "thread/tokenUsage/updated",
  "thread/settings/updated",
  "thread/compacted",
  "thread/goal/updated",
  "thread/goal/cleared",
]);
