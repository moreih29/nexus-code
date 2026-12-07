import {
  MAX_MARK_SEEN,
  type RemoteSession,
  type RpcParams,
  type RpcResult,
} from "../../../../packages/remote-protocol/src/rpc";
import type { RemoteSeenResult } from "../../../shared/types/agent-view";
import { ipcCallResult } from "../../ipc/client";
import { useAgentViewStore } from "../../state/stores/agent-view";
import { observePeerSessions, refreshPeerSessions } from "../remote/room";
import { parseRemoteSessionKey, remoteSessionKey } from "./layout";

export type EventPage = RpcResult<"events.read">;
export type ResultState = { at: number; outcome?: "completed" | "error"; message?: string };
export type PendingResult = { at: number; seen?: true };
export type SeenChanges = Map<string, RemoteSeenResult | null>;
export type SeenResults = {
  get(key: string): RemoteSeenResult | undefined;
  entries(): Iterable<readonly [string, RemoteSeenResult]>;
  update(changes: SeenChanges): void;
};

export function withoutListing({
  listedAt: _listedAt,
  ...seen
}: RemoteSeenResult): RemoteSeenResult | null {
  return seen.at > 0 ? seen : null;
}

export function memorySeen(): SeenResults {
  const entries = new Map<string, RemoteSeenResult>();
  return {
    get: (key) => entries.get(key),
    entries: () => entries,
    update: (changes) => {
      for (const [key, value] of changes) {
        if (value === null) entries.delete(key);
        else entries.set(key, value);
      }
    },
  };
}

export function savedSeen(accountKey: string): SeenResults {
  return {
    get(key) {
      const { remoteSeen } = useAgentViewStore.getState();
      return remoteSeen?.accountKey === accountKey ? remoteSeen.entries.get(key) : undefined;
    },
    entries() {
      const { remoteSeen } = useAgentViewStore.getState();
      return remoteSeen?.accountKey === accountKey ? remoteSeen.entries : [];
    },
    update(changes) {
      if (changes.size > 0) useAgentViewStore.getState().updateRemoteSeen(accountKey, changes);
    },
  };
}

export const RECEIPTS = "sessions.markSeen";
export const RECEIPT_RETRY_DELAYS = [1_000, 2_000, 4_000];
export type Receipt = RpcParams<typeof RECEIPTS>["seen"][number];
export type QueuedReceipt = { receipt: Receipt; retries: number };
export type ResultRow = { deviceId: string; session: RemoteSession; hostReceipts?: boolean };

export function hostResultTime(row: RemoteSession): number | undefined {
  const { since } = row;
  if (
    row.state === "new-result" &&
    !row.failed &&
    !row.limitWait &&
    !row.waiting &&
    since !== undefined &&
    Number.isFinite(since)
  )
    return since;
}

export function receiptTime(saved: RemoteSeenResult | undefined): number | undefined {
  if (saved && !saved.undated && saved.at > 0) return saved.at;
}

export interface ReceiptWatch {
  rejoin: number;
  users: number;
  stop(): void;
}

export class ReadReceipts {
  private readonly watches = new Map<string, ReceiptWatch>();
  private readonly waiting = new Map<string, Map<string, QueuedReceipt>>();
  private readonly sending = new Set<string>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly acknowledged = new Map<string, Map<string, number>>();

  constructor(private readonly saved: SeenResults) {}

  hides(deviceId: string, key: string, since: number): boolean {
    return (
      since <= (receiptTime(this.saved.get(key)) ?? -Infinity) ||
      since <= (this.acknowledged.get(deviceId)?.get(key) ?? -Infinity)
    );
  }

  mark(rows: readonly ResultRow[]): void {
    const changes: SeenChanges = new Map();
    const devices = new Set<string>();
    for (const { deviceId, session } of rows) {
      const upTo = hostResultTime(session);
      const key = remoteSessionKey({ deviceId, ...session });
      if (
        upTo === undefined ||
        upTo <= (changes.get(key)?.at ?? -Infinity) ||
        this.hides(deviceId, key, upTo)
      )
        continue;
      const { workspaceId, tabId } = session;
      changes.set(key, { at: upTo });
      this.enqueue(deviceId, key, { workspaceId, tabId, upTo });
      devices.add(deviceId);
    }
    this.saved.update(changes);
    for (const deviceId of devices) void this.send(deviceId);
  }

  private enqueue(deviceId: string, key: string, receipt: Receipt): void {
    let pending = this.waiting.get(deviceId);
    if (!pending) {
      pending = new Map();
      this.waiting.set(deviceId, pending);
    }
    if ((pending.get(key)?.receipt.upTo ?? -Infinity) < receipt.upTo)
      pending.set(key, { receipt, retries: 0 });
  }

  private retry(
    deviceId: string,
    pending: Map<string, QueuedReceipt>,
    batch: readonly [string, QueuedReceipt][],
  ): void {
    let nextDelay = Infinity;
    for (const [key, item] of batch) {
      const delay = RECEIPT_RETRY_DELAYS[item.retries];
      if (delay === undefined || pending.has(key)) continue;
      pending.set(key, { receipt: item.receipt, retries: item.retries + 1 });
      nextDelay = Math.min(nextDelay, delay);
    }
    if (!Number.isFinite(nextDelay)) return;
    const timer = setTimeout(() => {
      this.retryTimers.delete(deviceId);
      void this.send(deviceId);
    }, nextDelay);
    this.retryTimers.set(deviceId, timer);
  }

  private stopWatch(deviceId: string, watch: ReceiptWatch): void {
    this.watches.delete(deviceId);
    watch.stop();
    const timer = this.retryTimers.get(deviceId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.retryTimers.delete(deviceId);
      this.waiting.delete(deviceId);
    }
  }

  private async send(deviceId: string): Promise<void> {
    const pending = this.waiting.get(deviceId);
    if (!pending?.size || this.sending.has(deviceId) || this.retryTimers.has(deviceId)) return;
    const watch = this.watches.get(deviceId);
    const batch = [...pending].slice(0, MAX_MARK_SEEN);
    for (const [key] of batch) pending.delete(key);
    this.sending.add(deviceId);
    let delivered = false;
    try {
      const result = await ipcCallResult("remote", "peerSessionsMarkSeen", {
        deviceId,
        seen: batch.map(([, { receipt }]) => receipt),
      });
      if (!result.ok) return;
      delivered = true;
      const acknowledged = this.acknowledged.get(deviceId) ?? new Map<string, number>();
      this.acknowledged.set(deviceId, acknowledged);
      const changes: SeenChanges = new Map();
      for (const [
        key,
        {
          receipt: { upTo },
        },
      ] of batch) {
        acknowledged.set(key, upTo);
        if (receiptTime(this.saved.get(key)) === upTo) changes.set(key, null);
        if (pending.get(key)?.receipt.upTo === upTo) pending.delete(key);
      }
      this.saved.update(changes);
      refreshPeerSessions(deviceId);
    } catch {
    } finally {
      this.sending.delete(deviceId);
      if (!delivered && watch && this.watches.get(deviceId) === watch)
        this.retry(deviceId, pending, batch);
      if (pending.size > 0) void this.send(deviceId);
      else this.waiting.delete(deviceId);
    }
  }

  private reconcile(
    deviceId: string,
    sessions: readonly RemoteSession[],
    incomplete: ReadonlySet<string>,
    previouslyIncomplete?: ReadonlySet<string>,
  ): void {
    const listing = new Map(sessions.map((row) => [remoteSessionKey({ deviceId, ...row }), row]));
    const changes: SeenChanges = new Map();
    for (const [key, saved] of this.saved.entries()) {
      const target = parseRemoteSessionKey(key);
      if (
        target?.deviceId !== deviceId ||
        incomplete.has(target.workspaceId) ||
        (previouslyIncomplete && !previouslyIncomplete.has(target.workspaceId))
      )
        continue;
      const row = listing.get(key);
      const upTo = row && hostResultTime(row);
      if (row && upTo !== undefined && upTo <= (receiptTime(saved) ?? -Infinity)) {
        const { workspaceId, tabId } = row;
        changes.set(key, { at: upTo });
        this.enqueue(deviceId, key, { workspaceId, tabId, upTo });
      } else {
        changes.set(key, null);
      }
    }
    this.saved.update(changes);
    void this.send(deviceId);
  }

  watch(deviceId: string, rejoin: number): () => void {
    const current = this.watches.get(deviceId);
    let watch = current;
    if (!watch || watch.rejoin !== rejoin) {
      if (current) this.stopWatch(deviceId, current);
      let remaining: ReadonlySet<string> | undefined;
      watch = { rejoin, users: 0, stop: () => {} };
      this.watches.set(deviceId, watch);
      watch.stop = observePeerSessions(deviceId, rejoin, (listing) => {
        if (listing.status !== "ready") return;
        this.acknowledged.delete(deviceId);
        if (remaining?.size === 0) return;
        const incomplete = new Set(listing.list.incompleteWorkspaces);
        this.reconcile(deviceId, listing.list.sessions, incomplete, remaining);
        remaining = remaining
          ? new Set([...remaining].filter((id) => incomplete.has(id)))
          : incomplete;
      });
    }
    watch.users++;
    return () => {
      watch.users--;
      if (watch.users > 0 || this.watches.get(deviceId) !== watch) return;
      this.stopWatch(deviceId, watch);
    };
  }
}

export let accountReceipts: { key: string; receipts: ReadReceipts } | undefined;

export function receiptsFor(accountKey: string): ReadReceipts {
  if (accountReceipts?.key !== accountKey)
    accountReceipts = { key: accountKey, receipts: new ReadReceipts(savedSeen(accountKey)) };
  return accountReceipts.receipts;
}
