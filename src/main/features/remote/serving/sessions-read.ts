import type { RpcParams } from "../../../../../packages/remote-protocol/src";
import type { CliSessionsSnapshotCursor, CliSessionTab, CliUiOps } from "../../../../shared/cli/ui";
import type { CliServices, SessionsRenderer, SessionsRevision } from "../../cli/context";
import { SESSIONS_POLL_MS } from "../session-watches";
import { RENDERER_READ_MAX_MS, type ReadBudget } from "./read-budget";

const UNREAD_RESULTS_MAX_AGE_MS = 30_000;

type UnreadResults = CliUiOps["sessions.results"]["result"]["unread"];
const lastUnreadResults = new WeakMap<
  CliServices | SessionsRenderer,
  { startedAt: number; unread: UnreadResults }
>();

export function unreadResults(
  source: CliServices | SessionsRenderer | undefined,
  startedAt: number,
  unread: UnreadResults | undefined,
): { unread?: UnreadResults; readAt: number } {
  if (!source) return { unread, readAt: startedAt };
  const last = lastUnreadResults.get(source);
  if (unread && (!last || startedAt >= last.startedAt)) {
    lastUnreadResults.set(source, { startedAt, unread });
    return { unread, readAt: startedAt };
  }
  if (last && performance.now() - last.startedAt < UNREAD_RESULTS_MAX_AGE_MS) {
    return { unread: last.unread, readAt: last.startedAt };
  }
  lastUnreadResults.delete(source);
  return { readAt: startedAt };
}

interface Receipt {
  readonly upTo: number;
  readonly requestedAt: number;
  takenAt: number;
}

const RECEIPT_MAX_AGE_MS = UNREAD_RESULTS_MAX_AGE_MS;

const receipts = new WeakMap<SessionsRevision, Map<string, Receipt[]>>();

const receiptKey = (workspaceId: string, tabId: string) => `${workspaceId}\0${tabId}`;

export function liveReceipts(revisions: SessionsRevision): Map<string, Receipt[]> {
  let byTab = receipts.get(revisions);
  if (!byTab) {
    byTab = new Map();
    receipts.set(revisions, byTab);
  }
  const now = performance.now();
  for (const [key, list] of byTab) {
    const live = list.filter(
      (r) =>
        now - r.requestedAt < RECEIPT_MAX_AGE_MS ||
        (Number.isFinite(r.takenAt) && now - r.takenAt < RECEIPT_MAX_AGE_MS),
    );
    if (live.length === 0) byTab.delete(key);
    else if (live.length < list.length) byTab.set(key, live);
  }
  return byTab;
}

export function holdReceipts(
  services: CliServices,
  seen: RpcParams<"sessions.markSeen">["seen"],
): { taken(): void; failed(): void } {
  const revisions = services.sessionsRevision;
  if (!revisions) return { taken() {}, failed() {} };
  const byTab = liveReceipts(revisions);
  const held = seen.map(({ workspaceId, tabId, upTo }) => {
    const receipt: Receipt = { upTo, requestedAt: performance.now(), takenAt: Infinity };
    const key = receiptKey(workspaceId, tabId);
    byTab.set(key, [...(byTab.get(key) ?? []), receipt]);
    return { key, receipt };
  });
  return {
    taken() {
      const now = performance.now();
      for (const { receipt } of held) receipt.takenAt = now;
    },
    failed() {
      for (const { key, receipt } of held) {
        const rest = (byTab.get(key) ?? []).filter((r) => r !== receipt);
        if (rest.length > 0) byTab.set(key, rest);
        else byTab.delete(key);
      }
    },
  };
}

export function receiptCovers(
  byTab: ReadonlyMap<string, readonly Receipt[]> | undefined,
  workspaceId: string,
  tabId: string,
  since: number,
  readAt: number,
): boolean {
  return (
    byTab
      ?.get(receiptKey(workspaceId, tabId))
      ?.some((r) => since <= r.upTo && readAt <= r.takenAt) ?? false
  );
}

export const SESSIONS_REREAD_MS = 10_000 - SESSIONS_POLL_MS - RENDERER_READ_MAX_MS;

interface RendererRead {
  readonly tabs: readonly (readonly CliSessionTab[] | undefined)[];
  readonly unread: UnreadResults | undefined;
  readonly unreadAt: number;
}

type SessionsSnapshot = CliUiOps["sessions.snapshot"]["result"];

const lastReads = new WeakMap<
  SessionsRenderer,
  { key: string; revision: number; readAt: number; read: RendererRead }
>();

function wholeRead(snapshot: SessionsSnapshot, workspaces: number): boolean {
  return (
    snapshot.unread !== undefined &&
    snapshot.workspaces.length === workspaces &&
    snapshot.workspaces.every(
      ({ tabs }) =>
        tabs?.every((tab) => (tab.type !== "claude" && tab.type !== "codex") || tab.chat) ?? false,
    )
  );
}

async function readSnapshot(
  budget: ReadBudget,
  workspaceIds: string[],
  renderer: SessionsRenderer | undefined,
): Promise<SessionsSnapshot | undefined> {
  const ask = async (cursor?: CliSessionsSnapshotCursor) => {
    if (renderer?.closed) return undefined;
    const page = await budget
      .ui(
        "sessions.snapshot",
        { workspaceIds, ...(cursor ? { cursor } : {}) },
        undefined,
        renderer?.snapshot,
      )
      .catch(() => undefined);
    if (renderer?.closed) return undefined;
    if (page && Number.isSafeInteger(page.revision)) renderer?.saw(page.revision);
    return page;
  };
  const first = await ask();
  if (!first?.next) return first;

  const workspaces = [...first.workspaces];
  let next: CliSessionsSnapshotCursor | undefined = first.next;
  while (next) {
    const { workspace, tab } = next;
    const page = await ask(next);
    if (renderer?.closed) return undefined;
    if (!page || page.revision !== first.revision) {
      workspaces.length = workspace;
      break;
    }
    if (tab > 0) {
      const previous = workspaces[workspace]?.tabs;
      const more = page.workspaces[0]?.tabs;
      workspaces[workspace] = previous && more ? { tabs: [...previous, ...more] } : {};
    }
    workspaces.push(...page.workspaces.slice(tab > 0 ? 1 : 0));
    next = page.next;
  }
  return { revision: first.revision, workspaces, unread: first.unread };
}

export async function readRenderer(
  services: CliServices,
  budget: ReadBudget,
  workspaceIds: string[],
): Promise<RendererRead> {
  const renderer = services.sessionsRevision?.current();
  const key = workspaceIds.join("\n");
  const last = renderer && lastReads.get(renderer);
  if (
    renderer &&
    last &&
    last.key === key &&
    last.revision === renderer.latest &&
    performance.now() - last.readAt < SESSIONS_REREAD_MS
  ) {
    return last.read;
  }
  const startedAt = performance.now();
  const snapshot = await readSnapshot(budget, workspaceIds, renderer);
  const source = services.sessionsRevision ? (renderer?.closed ? undefined : renderer) : services;
  const { unread, readAt } = unreadResults(source, startedAt, snapshot?.unread);
  const read: RendererRead = {
    tabs: workspaceIds.map((_, index) => snapshot?.workspaces[index]?.tabs),
    unread,
    unreadAt: readAt,
  };
  if (
    renderer &&
    !renderer.closed &&
    snapshot &&
    snapshot.revision === renderer.latest &&
    startedAt >= (lastReads.get(renderer)?.readAt ?? -Infinity) &&
    wholeRead(snapshot, workspaceIds.length)
  ) {
    lastReads.set(renderer, { key, revision: snapshot.revision, readAt: startedAt, read });
  }
  return read;
}
