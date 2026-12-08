import { expect, test } from "bun:test";
import { ipcSettled } from "../../../../src/renderer/ipc/client";
import { ipcErr, ipcOk } from "../../../../src/shared/ipc/result";

test("a call that throws settles as a failure carrying its message", async () => {
  const result = await ipcSettled(Promise.reject(new Error("handler failed")));
  expect(result).toMatchObject({ ok: false, kind: "failed", message: "handler failed" });
});

test("a call's own answer passes through unchanged", async () => {
  const ok = ipcOk(3);
  const err = ipcErr("not-found", "gone");
  expect(await ipcSettled(Promise.resolve(ok))).toBe(ok);
  expect(await ipcSettled(Promise.resolve(err))).toBe(err);
});
