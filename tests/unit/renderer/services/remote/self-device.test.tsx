import { expect, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import * as ipc from "../../../../../src/renderer/ipc/client";
import { useSelfDeviceId } from "../../../../../src/renderer/services/remote/self-device";
import { ipcOk } from "../../../../../src/shared/ipc/result";
import { withTestDom } from "../../../../helpers/test-dom";

test("an account change heard before the first reply is not undone by it", async () => {
  let reply: ((value: unknown) => void) | undefined;
  let changed: ((state: unknown) => void) | undefined;
  const call = spyOn(ipc, "ipcCallResult").mockImplementation(
    (() =>
      new Promise((resolve) => {
        reply = resolve;
      })) as never,
  );
  const listen = spyOn(ipc, "ipcListen").mockImplementation(((
    _channel: string,
    _event: string,
    callback: (state: unknown) => void,
  ) => {
    changed = callback;
    return () => {};
  }) as never);
  const seen: (string | undefined)[] = [];
  function Probe() {
    seen.push(useSelfDeviceId());
    return null;
  }
  try {
    await withTestDom(async (_host, root) => {
      await act(async () => root.render(createElement(Probe)));
      await act(async () => changed?.({ status: "signed-out" }));
      await act(async () => reply?.(ipcOk({ status: "signed-in", device: { id: "old" } })));
      expect(seen.at(-1)).toBeUndefined();
    });
  } finally {
    call.mockRestore();
    listen.mockRestore();
  }
});
