import { describe, expect, test } from "bun:test";
import { act } from "react";
import { DevicesGroup } from "../../../../../src/renderer/components/settings/panels/remote-devices-group";
import type { RoomState } from "../../../../../src/shared/remote/room";
import { withTestDom } from "../../../../helpers/test-dom";

const room = {
  status: "online",
  peers: [{ id: "p9", name: "Phone", online: true }],
} as unknown as RoomState;

async function settle() {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe("the devices list in remote settings", () => {
  test("asks for the list once more, not forever, for a peer the list leaves out", async () => {
    await withTestDom(async (_host, root) => {
      let asked = 0;
      Object.assign(window, {
        ipc: {
          listen: () => () => {},
          cancel: () => {},
          call: (_channel: string, method: string) => {
            if (method === "devices") asked += 1;
            return Promise.resolve([]);
          },
        },
      });
      await act(async () =>
        root.render(<DevicesGroup thisDevice="d1" room={room} keyState={null} />),
      );
      await settle();
      expect(asked).toBe(2);
    });
  });

  test("lets the list be refreshed again after a failed request", async () => {
    await withTestDom(async (host, root) => {
      Object.assign(window, {
        ipc: {
          listen: () => () => {},
          cancel: () => {},
          call: () => Promise.reject(new Error("closed")),
        },
      });
      await act(async () =>
        root.render(<DevicesGroup thisDevice="d1" room={null} keyState={null} />),
      );
      await settle();
      const refresh = host.querySelector("button");
      expect(refresh?.hasAttribute("disabled")).toBe(false);
      expect(host.querySelector("[role=alert]")).not.toBeNull();
    });
  });
});
