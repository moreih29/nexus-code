import { useCallback, useEffect, useRef, useState } from "react";
import type { RpcResult } from "../../../../packages/remote-protocol/src/rpc";
import { ipcCallResult, unwrapIpcResult } from "../../ipc/client";
import type { PeerChatRef } from "./peer-mcp";

export type PeerInstructionsRead = RpcResult<"chat.instructions">;

export type PeerInstructionsState =
  | { readonly status: "loading" }
  | { readonly status: "failed" }
  | { readonly status: "ready"; readonly value: PeerInstructionsRead };

export interface PeerInstructions {
  readonly state: PeerInstructionsState;
  refresh(): void;
  save(text: string): Promise<void>;
}

export function usePeerInstructions(ref: PeerChatRef): PeerInstructions {
  const { deviceId, workspaceId, tabId } = ref;
  const [state, setState] = useState<PeerInstructionsState>({ status: "loading" });
  const asked = useRef(0);
  const chat = JSON.stringify([deviceId, workspaceId, tabId]);
  const shownChat = useRef(chat);
  shownChat.current = chat;

  const refresh = useCallback(() => {
    const n = ++asked.current;
    setState((now) => (now.status === "ready" ? now : { status: "loading" }));
    void ipcCallResult("remote", "peerChatInstructions", { deviceId, workspaceId, tabId }).then(
      (result) => {
        if (n !== asked.current) return;
        setState(result.ok ? { status: "ready", value: result.value } : { status: "failed" });
      },
      () => {
        if (n === asked.current) setState({ status: "failed" });
      },
    );
  }, [deviceId, workspaceId, tabId]);

  useEffect(() => {
    refresh();
    return () => {
      asked.current++;
    };
  }, [refresh]);

  const save = useCallback(
    async (text: string) => {
      const { instructions } = unwrapIpcResult(
        await ipcCallResult("remote", "peerChatInstructionsSet", {
          deviceId,
          workspaceId,
          tabId,
          text,
        }),
      );
      if (shownChat.current !== chat) return;
      asked.current++;
      const session = text.trim() ? text : "";
      setState((now) =>
        now.status === "ready"
          ? { status: "ready", value: { ...now.value, instructions, session } }
          : now,
      );
    },
    [deviceId, workspaceId, tabId, chat],
  );

  return { state, refresh, save };
}
