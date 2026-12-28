import { expect, test } from "bun:test";
import {
  MAX_REQUESTS_AT_ONCE,
  RequestGate,
} from "../../../../../src/main/features/pty/request-gate";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function agent() {
  const open: Array<{ readonly id: number; readonly end: (failed?: boolean) => void }> = [];
  return {
    open,
    request: (id: number) => () =>
      new Promise<number>((resolve, reject) =>
        open.push({ id, end: (failed) => (failed ? reject(new Error("gone")) : resolve(id)) }),
      ),
  };
}

test("a burst of requests reaches the agent in order and never all at once", async () => {
  const gate = new RequestGate();
  const { open, request } = agent();
  const ids = Array.from({ length: MAX_REQUESTS_AT_ONCE + 3 }, (_, id) => id);
  const results = ids.map((id) => gate.run("w", request(id)));
  await settle();
  expect(open).toHaveLength(MAX_REQUESTS_AT_ONCE);
  open[0]?.end();
  await settle();
  expect(open).toHaveLength(MAX_REQUESTS_AT_ONCE + 1);
  for (let next = 1; next < ids.length; next++) {
    open[next]?.end();
    await settle();
  }
  expect(await Promise.all(results)).toEqual(ids);
  expect(open.map(({ id }) => id)).toEqual(ids);
});

test("a failed request makes room, and workspaces do not wait for each other", async () => {
  const gate = new RequestGate();
  const { open, request } = agent();
  const full = Array.from({ length: MAX_REQUESTS_AT_ONCE }, (_, id) => gate.run("w", request(id)));
  const waiting = gate.run("w", request(900));
  void gate.run("other", request(901));
  await settle();
  expect(open.at(-1)?.id).toBe(901);
  open[0]?.end(true);
  await expect(full[0]).rejects.toThrow("gone");
  await settle();
  expect(open.at(-1)?.id).toBe(900);
  open.at(-1)?.end();
  expect(await waiting).toBe(900);
});
