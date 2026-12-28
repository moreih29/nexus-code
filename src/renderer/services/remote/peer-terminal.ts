import { useCallback, useEffect, useRef, useState } from "react";
import { patchTerminalText, type TerminalCaret } from "../../../../packages/remote-protocol/src";
import { createLogger } from "../../../shared/log/renderer";
import type { RoomState } from "../../../shared/remote/room";
import { ipcCallResult, ipcListen, unwrapIpcResult } from "../../ipc/client";
import { holdPeerWatch, usePeerWatch } from "./peer-watch";
import { PEER_READ_MS, type PeerRead, peerRejoins } from "./room";
import { type OlderBlock, OlderLines } from "./terminal-older";
import { TerminalTyping } from "./terminal-typing";

const log = createLogger("peer-terminal");

export interface TerminalRef {
  deviceId: string;
  workspaceId: string;
  tabId: string;
}

export function watchPeerTerminalTyping(
  target: TerminalRef,
  onTyping: (typing: TerminalTyping | null) => void,
  onFailure: (error: unknown) => void,
): () => void {
  let live = true;
  let heardRoom = false;
  let connection: number | undefined;
  let typing: TerminalTyping | null = null;

  const applyRoom = (room: RoomState) => {
    const peer = room.peers.find(({ id }) => id === target.deviceId);
    const next =
      room.status === "online" && peer?.online && peer.serves?.includes("terminal.control")
        ? peerRejoins(peer)
        : undefined;
    if (next === connection) return;

    const discarded = typing?.dispose();
    connection = next;
    typing =
      next === undefined
        ? null
        : new TerminalTyping(async (input) => {
            unwrapIpcResult(
              await ipcCallResult("remote", "peerTerminalInput", { ...target, ...input }),
            );
          }, onFailure);
    onTyping(typing);
    if (discarded) onFailure(new Error("Remote terminal connection changed with input waiting"));
  };

  const off = ipcListen("remote", "roomChanged", (room) => {
    if (!live) return;
    heardRoom = true;
    applyRoom(room);
  });
  void ipcCallResult("remote", "room", undefined)
    .then((result) => {
      if (!live || heardRoom) return;
      if (result.ok) applyRoom(result.value);
      else log.warn(`Remote terminal room snapshot failed: ${result.message}`);
    })
    .catch((error: unknown) => {
      if (live && !heardRoom) log.warn(`Remote terminal room snapshot failed: ${String(error)}`);
    });

  return () => {
    live = false;
    off();
    typing?.dispose();
  };
}

export interface PeerScreen {
  text: string;
  caret?: TerminalCaret;
}

function screenOf(text: string, caret: TerminalCaret | undefined): PeerScreen {
  return caret ? { text, caret } : { text };
}

export const TERMINAL_QUIET_MS = 5000;
export const TERMINAL_RECHECK_MS = 60_000;

export function screenMissedUpdate(current: PeerScreen, fresh: PeerScreen): boolean {
  return (
    current.text !== fresh.text ||
    current.caret?.line !== fresh.caret?.line ||
    current.caret?.column !== fresh.caret?.column
  );
}

interface TerminalWatch {
  id: string;
  rev: number;
}

export interface PeerTerminal {
  readonly read: PeerRead<PeerScreen>;
  readonly older: readonly OlderBlock[];
  readonly wantOlder: (wanted: boolean) => void;
}

const NO_OLDER: readonly OlderBlock[] = [];

export function usePeerTerminal(ref: TerminalRef, lines: number, shown: boolean): PeerTerminal {
  const { deviceId, workspaceId, tabId } = ref;
  const [older, setOlder] = useState<readonly OlderBlock[]>(NO_OLDER);
  const olderLines = useRef<OlderLines | null>(null);
  const olderWanted = useRef(false);
  const heardText = useRef("");
  const [read, setRead] = useState<PeerRead<PeerScreen>>({ status: "loading" });
  const latest = useRef(read);
  latest.current = read;
  const heardAt = useRef(0);
  const checkedAt = useRef(0);
  const changedSinceCheck = useRef(false);

  const { online } = usePeerWatch<TerminalWatch, "peerTerminalUpdate">({
    deviceId,
    target: JSON.stringify([workspaceId, tabId, lines]),
    shown,
    updates: "peerTerminalUpdate",
    start(session) {
      const target = { deviceId, workspaceId, tabId };
      let poll: ReturnType<typeof setTimeout> | undefined;
      let probing = false;
      const failed = (result: { kind: string; message?: string }) => {
        if (result.kind === "not-found") {
          setRead({ status: "gone" });
          return true;
        }
        setRead((now) =>
          now.status === "ready" ? now : { status: "unavailable", message: result.message },
        );
        return false;
      };
      const readAgain = () => {
        void ipcCallResult("remote", "peerTerminal", { ...target, lines, ansi: true }).then(
          (result) => {
            if (!session.live()) return;
            if (result.ok) {
              setRead({ status: "ready", value: screenOf(result.value.text, result.value.caret) });
            } else if (failed(result)) return;
            poll = setTimeout(readAgain, PEER_READ_MS);
          },
        );
      };
      const stop = holdPeerWatch(
        JSON.stringify(["terminal", deviceId, workspaceId, tabId]),
        () =>
          ipcCallResult("remote", "peerTerminalWatch", {
            ...target,
            lines,
            ansi: true,
            scrolls: true,
          }),
        (watchId) => ipcCallResult("remote", "peerTerminalUnwatch", { deviceId, watchId }),
        (result) => {
          if (result.ok) {
            heardAt.current = Date.now();
            checkedAt.current = heardAt.current;
            changedSinceCheck.current = false;
            const { watchId } = result.value;
            session.opened({ id: watchId, rev: 0 });
            heardText.current = result.value.text;
            olderLines.current = new OlderLines({
              fetch: (before) =>
                ipcCallResult("remote", "peerTerminalOlder", {
                  deviceId,
                  watchId,
                  ...(before === undefined ? {} : { before }),
                }),
              show: setOlder,
            });
            olderLines.current.want(olderWanted.current);
            setRead({ status: "ready", value: screenOf(result.value.text, result.value.caret) });
            return;
          }
          if (failed(result)) return;
          if (result.kind === "unsupported") readAgain();
          else session.retry();
        },
      );
      return {
        update(update) {
          heardAt.current = Date.now();
          changedSinceCheck.current = true;
          const before = heardText.current;
          const text = patchTerminalText(before, update);
          heardText.current = text;
          olderLines.current?.changed(update, before, text);
          setRead((now) =>
            now.status === "ready" ? { status: "ready", value: screenOf(text, update.caret) } : now,
          );
        },
        probe(w) {
          const before = latest.current;
          if (probing) return;
          const now = Date.now();
          const quiet =
            before.status === "ready" &&
            now - heardAt.current > TERMINAL_QUIET_MS &&
            (changedSinceCheck.current || now - checkedAt.current >= TERMINAL_RECHECK_MS);
          if (quiet) {
            checkedAt.current = now;
            changedSinceCheck.current = false;
          }
          const revision = w.rev;
          probing = true;
          void ipcCallResult(
            "remote",
            "peerTerminal",
            quiet ? { ...target, lines, ansi: true } : { ...target, lines: 1 },
          )
            .then((result) => {
              if (!session.live()) return;
              if (!result.ok) {
                if (result.kind === "not-found") setRead({ status: "gone" });
                return;
              }
              if (
                quiet &&
                session.current() === w &&
                w.rev === revision &&
                latest.current === before &&
                screenMissedUpdate(before.value, screenOf(result.value.text, result.value.caret))
              ) {
                session.again();
              }
            })
            .finally(() => {
              probing = false;
            });
        },
        stop() {
          clearTimeout(poll);
          olderLines.current?.end();
          olderLines.current = null;
          stop();
        },
      };
    },
  });

  const wantOlder = useCallback((wanted: boolean) => {
    if (olderWanted.current === wanted) return;
    olderWanted.current = wanted;
    olderLines.current?.want(wanted);
  }, []);

  return {
    read: !online && read.status === "loading" ? { status: "unavailable" } : read,
    older,
    wantOlder,
  };
}

export const TERMINAL_RESIZE_MS = 150;

export interface TerminalSize {
  cols: number;
  rows: number;
}

export function usePeerTerminalSize(
  target: TerminalRef,
  active: boolean,
): (size: TerminalSize) => void {
  const { deviceId, workspaceId, tabId } = target;
  const [size, setSize] = useState<TerminalSize | null>(null);
  const cols = size?.cols;
  const rows = size?.rows;
  useEffect(() => {
    if (!active || cols === undefined || rows === undefined) return;
    const timer = setTimeout(() => {
      void ipcCallResult("remote", "peerTerminalResize", {
        deviceId,
        workspaceId,
        tabId,
        cols,
        rows,
      }).then((result) => {
        if (!result.ok) log.debug(`Remote terminal resize failed: ${result.message}`);
      });
    }, TERMINAL_RESIZE_MS);
    return () => clearTimeout(timer);
  }, [active, cols, rows, deviceId, workspaceId, tabId]);
  return (next) =>
    setSize((now) => (now?.cols === next.cols && now.rows === next.rows ? now : next));
}
