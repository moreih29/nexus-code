import { expect, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import * as ipc from "../../../../../src/renderer/ipc/client";
import {
  type PeerInstructions,
  usePeerInstructions,
} from "../../../../../src/renderer/services/remote/peer-instructions";
import { ipcOk } from "../../../../../src/shared/ipc/result";
import { withTestDom } from "../../../../helpers/test-dom";

test("a save that ends after another chat is shown leaves that chat's instructions alone", async () => {
  let saved: ((value: unknown) => void) | undefined;
  const call = spyOn(ipc, "ipcCallResult").mockImplementation(((
    _channel: string,
    method: string,
    args: { tabId: string },
  ) =>
    method === "peerChatInstructionsSet"
      ? new Promise((resolve) => {
          saved = resolve;
        })
      : Promise.resolve(
          ipcOk({ instructions: `read ${args.tabId}`, session: `own ${args.tabId}` }),
        )) as never);
  let shown: PeerInstructions | undefined;
  function Probe({ tabId }: { tabId: string }) {
    shown = usePeerInstructions({ deviceId: "d1", workspaceId: "w1", tabId });
    return null;
  }
  try {
    await withTestDom(async (_host, root) => {
      await act(async () => root.render(createElement(Probe, { tabId: "a" })));
      let saving: Promise<void> | undefined;
      await act(async () => {
        saving = shown?.save("new for a");
      });
      await act(async () => root.render(createElement(Probe, { tabId: "b" })));
      await act(async () => {
        saved?.(ipcOk({ instructions: "joined for a" }));
        await saving;
      });
      expect(shown?.state).toEqual({
        status: "ready",
        value: { instructions: "read b", session: "own b" },
      });
    });
  } finally {
    call.mockRestore();
  }
});
