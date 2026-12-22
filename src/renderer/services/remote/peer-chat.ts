import { useCallback, useRef, useState } from "react";
import {
  type ChatPage,
  type ChatPanel,
  type ChatUpdate,
  MAX_READ_ITEMS,
  patchPanel,
} from "../../../../packages/remote-protocol/src";
import { ipcCallResult } from "../../ipc/client";
import {
  applyUpdate,
  changedFrom,
  keepEarlier,
  watchMissedUpdate,
  withEarlier,
} from "./chat-model";
import { onPeerChatSent } from "./peer-chat-sent";
import { watchPeerChat } from "./peer-chat-watch";
import { forgetPeerSubmissions, observePeerEchoes } from "./peer-submissions";
import { usePeerWatch } from "./peer-watch";
import type { PeerRead } from "./room";

export const QUIET_MS = 5000;
export const LONG_QUIET_MS = 120_000;
export const SLOW_PROBE_MS = 60_000;
export const ECHO_WAIT_MS = 1_500;
export const EARLIER_ITEMS = 200;

export type WatchedChat = ChatPage & { panel?: ChatPanel };

export interface ChatRef {
  deviceId: string;
  workspaceId: string;
  tabId: string;
}

export interface PeerChat {
  read: PeerRead<WatchedChat>;
  sendReady: boolean;
  loadEarlier(): void;
  loadingEarlier: boolean;
}

interface ChatWatch {
  id: string;
  rev: number;
  start: number;
}

function panelAfter(panel: ChatPanel | undefined, update: ChatUpdate): ChatPanel | undefined {
  if (update.panel) return update.panel;
  return panel && update.panelPatch ? patchPanel(panel, update.panelPatch) : panel;
}

export function usePeerChat(ref: ChatRef, shown: boolean): PeerChat {
  const { deviceId, workspaceId, tabId } = ref;
  const [read, setRead] = useState<PeerRead<WatchedChat>>({ status: "loading" });
  const recoveryLimit = useRef<number | undefined>(undefined);
  const heardAt = useRef(0);
  const probedAt = useRef(0);
  const changedSince = useRef<number | null>(null);
  const latest = useRef(read);
  latest.current = read;
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  const { online, ready } = usePeerWatch<ChatWatch, "peerChatUpdate">({
    deviceId,
    target: JSON.stringify([workspaceId, tabId]),
    shown,
    updates: "peerChatUpdate",
    start(session) {
      const ref = { deviceId, workspaceId, tabId };
      let probing = false;
      const gone = () => {
        forgetPeerSubmissions(ref);
        setRead({ status: "gone" });
      };
      const recovery = recoveryLimit.current;
      recoveryLimit.current = undefined;
      const stop = watchPeerChat(ref, recovery, (result) => {
        if (result.ok) {
          const { watchId, ...page } = result.value;
          session.opened({ id: watchId, rev: 0, start: page.start });
          heardAt.current = Date.now();
          changedSince.current = null;
          observePeerEchoes(
            ref,
            page.items.map((item, i) => ({ index: page.start + i, item })),
            page.panel?.held ?? [],
          );
          setRead((now) => ({
            status: "ready",
            value: now.status === "ready" ? keepEarlier(now.value, page) : page,
          }));
          return;
        }
        if (result.kind === "not-found") {
          gone();
          return;
        }
        setRead((now) =>
          now.status === "ready" ? now : { status: "unavailable", message: result.message },
        );
        session.retry();
      });
      const check = (w: ChatWatch, force: boolean) => {
        const before = latest.current;
        const now = Date.now();
        if (probing || before.status !== "ready") return;
        if (!force && now - heardAt.current <= QUIET_MS) return;
        const checking = changedSince.current;
        if (
          !force &&
          checking === null &&
          now - heardAt.current > LONG_QUIET_MS &&
          now - probedAt.current < SLOW_PROBE_MS
        ) {
          return;
        }
        const { total } = before.value;
        const loaded = Math.max(1, Math.min(MAX_READ_ITEMS, total - w.start));
        const limit = Math.max(1, Math.min(loaded, total - (checking ?? total - 1)));
        const revision = w.rev;
        probing = true;
        probedAt.current = now;
        void ipcCallResult("remote", "peerChat", { deviceId, workspaceId, tabId, limit })
          .then((result) => {
            if (!session.live() || session.current() !== w || w.rev !== revision) return;
            if (!result.ok) {
              if (result.kind === "not-found") gone();
              return;
            }
            if (watchMissedUpdate(before.value, result.value)) {
              recoveryLimit.current = loaded;
              session.again();
              return;
            }
            if (changedSince.current === checking) changedSince.current = null;
          })
          .finally(() => {
            probing = false;
          });
      };
      let echoWait: ReturnType<typeof setTimeout> | undefined;
      const offSent = onPeerChatSent(ref, (since) => {
        clearTimeout(echoWait);
        echoWait = setTimeout(() => {
          const w = session.current();
          if (w && session.live() && heardAt.current < since) check(w, true);
        }, ECHO_WAIT_MS);
      });
      return {
        update(update, w) {
          heardAt.current = Date.now();
          setRead((now) => {
            if (now.status !== "ready") return now;
            const former = now.value.panel?.session?.id;
            const told = update.panel ?? update.panelPatch;
            const panel = panelAfter(now.value.panel, update);
            if (former && told && former !== panel?.session?.id) {
              queueMicrotask(session.again);
              return { status: "loading" };
            }
            const from = changedFrom(now.value, update);
            changedSince.current = Math.min(changedSince.current ?? from, from);
            const value = applyUpdate(now.value, update);
            if (!value) {
              queueMicrotask(session.again);
              return now;
            }
            if (update.total < w.start) w.start = value.start;
            if (update.items.length || told) {
              queueMicrotask(() => {
                if (session.live())
                  observePeerEchoes(ref, update.items, told ? (panel?.held ?? []) : undefined);
              });
            }
            return { status: "ready", value: panel ? { ...value, panel } : value };
          });
        },
        probe: (w) => check(w, false),
        stop: () => {
          offSent();
          clearTimeout(echoWait);
          stop();
        },
      };
    },
  });

  const loadEarlier = useCallback(() => {
    const now = latest.current;
    if (loadingEarlier || now.status !== "ready" || now.value.start === 0) return;
    const before = now.value.start;
    const sessionId = now.value.panel?.session?.id;
    setLoadingEarlier(true);
    void ipcCallResult("remote", "peerChat", {
      deviceId,
      workspaceId,
      tabId,
      before,
      limit: EARLIER_ITEMS,
    })
      .then((result) => {
        if (!result.ok) return;
        setRead((was) =>
          was.status === "ready" && was.value.panel?.session?.id === sessionId
            ? { status: "ready", value: withEarlier(was.value, result.value) }
            : was,
        );
      })
      .finally(() => setLoadingEarlier(false));
  }, [deviceId, workspaceId, tabId, loadingEarlier]);

  return {
    read: !online && read.status === "loading" ? { status: "unavailable" } : read,
    sendReady: ready && read.status === "ready",
    loadEarlier,
    loadingEarlier,
  };
}
