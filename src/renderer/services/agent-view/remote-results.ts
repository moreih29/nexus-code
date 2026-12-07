import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { RemoteSession } from "../../../../packages/remote-protocol/src/rpc";
import type { RoomPeer } from "../../../shared/remote/room";
import type { RemoteSeenResult } from "../../../shared/types/agent-view";
import { createListenerBus } from "../../../shared/util/listener-bus";
import { ipcCallResult } from "../../ipc/client";
import { useAgentViewStore } from "../../state/stores/agent-view";
import { useAppFocusStore } from "../../state/stores/app-focus";
import { observePeerSessions, peerRejoins, peerServes, useRemoteRoom } from "../remote/room";
import { remoteSessionKey } from "./layout";

import {
  type EventPage,
  hostResultTime,
  memorySeen,
  type PendingResult,
  RECEIPTS,
  ReadReceipts,
  type ResultRow,
  type ResultState,
  receiptsFor,
  type SeenChanges,
  type SeenResults,
  savedSeen,
  withoutListing,
} from "./remote-receipts";

export function forgetRemoteResult(target: Parameters<typeof remoteSessionKey>[0]): void {
  const { peerOrderAccount } = useAgentViewStore.getState();
  if (peerOrderAccount !== null)
    savedSeen(peerOrderAccount).update(new Map([[remoteSessionKey(target), null]]));
}

const PAGE_SIZE = 200;
const MAX_PAGES = 5;
const READ_INTERVAL_MS = 4000;

export class RemoteResults {
  private readonly changes = createListenerBus();
  private readonly history = new Map<string, Map<string, ResultState>>();
  private readonly cursors = new Map<string, number>();
  private readonly undated = new Map<string, Map<string, number>>();
  private readonly terminals = new Map<string, Set<string>>();
  private readonly running = new Map<string, Set<string>>();
  private readonly pending = new Map<string, Map<string, PendingResult>>();
  private readonly seen: SeenResults;
  private readonly receipts: ReadReceipts;
  private revision = 0;

  subscribe = this.changes.subscribe;
  snapshot = () => this.revision;

  constructor(accountKey: string | null = null) {
    this.seen = accountKey === null ? memorySeen() : savedSeen(accountKey);
    this.receipts = accountKey === null ? new ReadReceipts(this.seen) : receiptsFor(accountKey);
  }

  watchReceipts(deviceId: string, rejoin: number): () => void {
    return this.receipts.watch(deviceId, rejoin);
  }

  private changed() {
    this.revision++;
    this.changes.notify();
  }

  cursor(deviceId: string): number {
    return this.cursors.get(deviceId) ?? 0;
  }

  observe(
    deviceId: string,
    sessions: readonly RemoteSession[],
    at: number,
    supportsEvents = true,
  ): boolean {
    const before = this.undated.get(deviceId);
    const next = new Map<string, number>();
    const wasRunning = this.running.get(deviceId);
    const running = new Set<string>();
    const terminals = new Set<string>();
    const seenChanges: SeenChanges = new Map();
    const previous = this.pending.get(deviceId);
    const pending = new Map<string, PendingResult>();
    let urgent = false;
    let changed = false;
    for (const session of sessions) {
      const key = remoteSessionKey({ deviceId, ...session });
      const seen = this.seen.get(key);
      if (session.kind === "terminal" && session.state !== "ended") terminals.add(key);
      if (seen && (session.state === "ended" || (seen.undated && session.state !== "new-result")))
        seenChanges.set(key, null);
      if (seen?.listedAt !== undefined && session.state === "running")
        seenChanges.set(key, withoutListing(seen));
      if (session.since === undefined && session.state === "new-result")
        next.set(key, before?.get(key) ?? at);
      if (session.state === "running") {
        running.add(key);
        const history = this.history.get(deviceId);
        const outcome = history?.get(key);
        if (
          !wasRunning?.has(key) &&
          outcome &&
          (session.since === undefined || outcome.at <= session.since)
        )
          changed = (history?.delete(key) ?? false) || changed;
        continue;
      }
      if (session.kind === "terminal") continue;
      const finishedWorking = wasRunning?.has(key) === true;
      urgent ||= supportsEvents && finishedWorking;
      if (!supportsEvents || session.state !== "idle" || session.limitWait || session.failed)
        continue;
      if (finishedWorking) {
        pending.set(key, { at: session.since ?? at });
      } else {
        const waiting = previous?.get(key);
        if (waiting) pending.set(key, waiting);
      }
    }
    for (const key of this.terminals.get(deviceId) ?? []) {
      if (!terminals.has(key) && this.seen.get(key)) seenChanges.set(key, null);
    }
    this.terminals.set(deviceId, terminals);
    this.running.set(deviceId, running);
    this.pending.set(deviceId, pending);
    this.undated.set(deviceId, next);
    this.seen.update(seenChanges);
    if (
      changed ||
      seenChanges.size > 0 ||
      urgent ||
      pending.size !== (previous?.size ?? 0) ||
      next.size !== (before?.size ?? 0) ||
      [...next.keys()].some((key) => !before?.has(key))
    )
      this.changed();
    return urgent;
  }

  settleAfterRead(deviceId: string): () => void {
    const pending = [...(this.pending.get(deviceId) ?? [])];
    return () => {
      const current = this.pending.get(deviceId);
      let changed = false;
      const seenChanges: SeenChanges = new Map();
      for (const [key, item] of pending) {
        if (current?.get(key) !== item) continue;
        const event = this.history.get(deviceId)?.get(key);
        if (item.seen && event?.outcome === "completed")
          this.keepSeen(seenChanges, key, { at: event.at });
        current.delete(key);
        changed = true;
      }
      this.seen.update(seenChanges);
      if (changed) this.changed();
    };
  }

  applyPage(deviceId: string, { events }: EventPage, reset = false) {
    const previous = this.history.get(deviceId);
    const history = reset || !previous ? new Map<string, ResultState>() : previous;
    this.history.set(deviceId, history);
    let changed = reset && !!previous?.size;
    const seenChanges: SeenChanges = new Map();
    for (const event of events) {
      if (event.from === event.to) continue;
      const key = remoteSessionKey({ deviceId, ...event });
      if (event.to === "closed" || event.to === "exited") {
        changed = history.delete(key) || changed;
        if (this.seen.get(key)) seenChanges.set(key, null);
        continue;
      }
      const outcome =
        event.to === "error" || (event.kind !== "terminal" && event.to === "completed")
          ? event.to
          : undefined;
      const entry = history.get(key);
      if ((event.to === "idle" || event.to === "quiet") && entry?.outcome === "error") continue;
      const message = outcome === "error" ? event.message : undefined;
      if (entry?.at === event.at && entry.outcome === outcome && entry.message === message)
        continue;
      history.set(key, { at: event.at, outcome, message });
      changed = true;
    }
    this.seen.update(seenChanges);
    if (changed || seenChanges.size > 0) this.changed();
  }

  acceptPage(deviceId: string, page: EventPage): boolean {
    const since = this.cursor(deviceId);
    const reset = since > page.cursor;
    const next = page.more ? page.events.at(-1)?.seq : page.cursor;
    this.applyPage(deviceId, page, reset);
    this.cursors.set(deviceId, next ?? (reset ? 0 : since));
    return page.more && next !== undefined && next > (reset ? 0 : since);
  }

  session(
    deviceId: string,
    row: RemoteSession,
    reportsFailure = false,
    hostReceipts = false,
  ): RemoteSession {
    if (hostReceipts) {
      const since = hostResultTime(row);
      if (
        row.state !== "new-result" ||
        (since !== undefined &&
          !this.receipts.hides(deviceId, remoteSessionKey({ deviceId, ...row }), since))
      )
        return row;
      return { ...row, state: "idle" };
    }
    if (
      row.state === "running" ||
      row.state === "needs-you" ||
      row.state === "ended" ||
      row.limitWait ||
      row.failed
    )
      return row;
    const key = remoteSessionKey({ deviceId, ...row });
    const latestEvent = this.history.get(deviceId)?.get(key);
    const pending = this.pending.get(deviceId)?.get(key);
    if (!reportsFailure && row.state === "idle" && latestEvent?.outcome === "error") {
      return { ...row, failed: true, since: latestEvent.at, last: latestEvent.message ?? row.last };
    }
    const at =
      row.state === "new-result"
        ? (row.since ?? this.undated.get(deviceId)?.get(key) ?? 0)
        : latestEvent?.outcome === "completed"
          ? latestEvent.at
          : pending?.at;
    const seen = this.seen.get(key);
    const read =
      row.state === "new-result" && row.since === undefined
        ? seen?.undated
        : (seen?.listedAt !== undefined && seen.listedAt === (row.since ?? null)) ||
          (at !== undefined && at <= (seen?.at ?? -Infinity));
    const unread = at !== undefined && !pending?.seen && !read;
    const state = unread ? "new-result" : "idle";
    if (state === row.state && (!unread || at === row.since)) return row;
    return {
      ...row,
      state,
      ...(unread ? { since: at } : {}),
    };
  }

  private keepSeen(changes: SeenChanges, key: string, value: RemoteSeenResult): void {
    const before = changes.get(key) ?? this.seen.get(key);
    if (value.undated ? before?.undated : value.at <= (before?.at ?? -Infinity)) return;
    changes.set(key, value);
  }

  markSeen(rows: readonly ResultRow[]) {
    this.receipts.mark(rows.filter((row) => row.hostReceipts));
    let pendingChanged = false;
    const changes: SeenChanges = new Map();
    for (const { deviceId, session, hostReceipts } of rows) {
      if (
        hostReceipts ||
        session.state !== "new-result" ||
        session.failed ||
        session.limitWait ||
        session.waiting
      )
        continue;
      const key = remoteSessionKey({ deviceId, ...session });
      const waiting = this.pending.get(deviceId)?.get(key);
      if (waiting && !this.history.get(deviceId)?.get(key)?.outcome) {
        if (!waiting.seen) {
          waiting.seen = true;
          pendingChanged = true;
        }
      } else {
        const undated = session.since === undefined || this.undated.get(deviceId)?.has(key);
        this.keepSeen(changes, key, {
          at: undated ? 0 : (session.since ?? 0),
          ...(undated ? { undated: true } : {}),
        });
      }
    }
    this.seen.update(changes);
    if (pendingChanged || changes.size > 0) this.changed();
  }
}

export function markVisibleRemoteResult(
  accountKey: string,
  deviceId: string,
  session: RemoteSession | undefined,
  visible: boolean,
  focused: boolean,
  hostReceipts = false,
) {
  if (!visible || !session) return;
  if (hostReceipts) {
    if (focused) receiptsFor(accountKey).mark([{ deviceId, session }]);
    return;
  }
  const key = remoteSessionKey({ deviceId, ...session });
  const seen = savedSeen(accountKey);
  const before = seen.get(key);
  if (session.state === "ended" || (before?.undated && session.state !== "new-result")) {
    if (before) seen.update(new Map([[key, null]]));
    return;
  }
  if (session.state === "running" && before?.listedAt !== undefined) {
    seen.update(new Map([[key, withoutListing(before)]]));
    return;
  }
  if (!focused || session.failed || session.limitWait || session.waiting) return;
  if (session.state === "new-result") {
    const value: RemoteSeenResult = {
      at: session.since ?? 0,
      ...(session.since === undefined ? { undated: true } : {}),
    };
    if (value.undated ? !before?.undated : value.at > (before?.at ?? -Infinity))
      seen.update(new Map([[key, value]]));
  } else if (session.kind !== "terminal" && session.state === "idle") {
    const value = { at: before?.at ?? 0, listedAt: session.since ?? null };
    seen.update(new Map([[key, value]]));
  }
}

export function useRemotePaneSeen(
  deviceId: string,
  session: RemoteSession | undefined,
  visible: boolean,
) {
  const accountKey = useAgentViewStore((s) => s.peerOrderAccount);
  const focused = useAppFocusStore((s) => s.focused);
  const room = useRemoteRoom();
  const peer = room?.peers.find((p) => p.id === deviceId);
  const hostReceipts = peerServes(peer, RECEIPTS);
  const online = room?.status === "online" && peer?.online === true;
  const rejoin = peerRejoins(peer);
  useEffect(() => {
    if (accountKey !== null && hostReceipts && online && visible)
      return receiptsFor(accountKey).watch(deviceId, rejoin);
  }, [accountKey, deviceId, hostReceipts, online, rejoin, visible]);
  useEffect(() => {
    if (accountKey !== null)
      markVisibleRemoteResult(accountKey, deviceId, session, visible, focused, hostReceipts);
  }, [accountKey, deviceId, focused, hostReceipts, session, visible]);
}

export function watchResults(
  results: RemoteResults,
  deviceId: string,
  rejoin: number,
  hostReceipts = false,
) {
  if (hostReceipts) return results.watchReceipts(deviceId, rejoin);
  let live = true;
  let supported = true;
  let pending = true;
  let urgent = false;
  let reading = false;
  let nextRead = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const read = async () => {
    timer = undefined;
    if (!live || !supported || reading || !pending) return;
    pending = false;
    urgent = false;
    reading = true;
    nextRead = Date.now() + READ_INTERVAL_MS;
    const settle = results.settleAfterRead(deviceId);
    try {
      for (let page = 0; page < MAX_PAGES && live; page++) {
        const result = await ipcCallResult("remote", "peerSessionEvents", {
          deviceId,
          since: results.cursor(deviceId),
          limit: PAGE_SIZE,
        });
        if (!live) return;
        if (!result.ok) {
          supported = result.kind !== "unsupported";
          if (supported) pending = true;
          else results.settleAfterRead(deviceId)();
          return;
        }
        if (!results.acceptPage(deviceId, result.value)) {
          settle();
          return;
        }
      }
      pending = true;
    } catch {
      pending = true;
    } finally {
      reading = false;
      schedule();
    }
  };
  const schedule = () => {
    if (!live || !supported || !pending || reading || timer !== undefined) return;
    timer = setTimeout(() => void read(), urgent ? 0 : Math.max(0, nextRead - Date.now()));
  };
  const stop = observePeerSessions(deviceId, rejoin, (listing) => {
    if (listing.status !== "ready") return;
    if (results.observe(deviceId, listing.list.sessions, Date.now(), supported)) {
      urgent = true;
      clearTimeout(timer);
      timer = undefined;
    }
    pending = true;
    schedule();
  });
  schedule();
  return () => {
    live = false;
    clearTimeout(timer);
    stop();
  };
}

export function useRemoteResults(
  peers: readonly RoomPeer[],
  shown: boolean,
  accountKey: string | null,
): RemoteResults {
  const results = useMemo(() => new RemoteResults(accountKey), [accountKey]);
  useAgentViewStore((state) => state.remoteSeen);
  useSyncExternalStore(results.subscribe, results.snapshot, results.snapshot);
  const connections = JSON.stringify(
    peers.map((peer) => [peer.id, peerRejoins(peer), peerServes(peer, RECEIPTS)]),
  );
  useEffect(() => {
    if (!shown) return;
    const stops = (JSON.parse(connections) as [string, number, boolean][]).map(
      ([id, rejoin, receipts]) => watchResults(results, id, rejoin, receipts),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [connections, results, shown]);
  return results;
}
