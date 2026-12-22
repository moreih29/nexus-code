import { expect, test } from "bun:test";
import { askOnce } from "../../../../../src/renderer/services/remote/ask-once";
import { ipcErr, ipcOk } from "../../../../../src/shared/ipc/result";

test("the same thing asked after a lost answer carries the same key, and a new one otherwise", async () => {
  const keys: string[] = [];
  const lost = async (key: string) => {
    keys.push(key);
    return ipcErr("unavailable", "no answer in time");
  };
  const done = async (key: string) => {
    keys.push(key);
    return ipcOk("made");
  };
  await askOnce(["chat", "w1"], lost);
  await askOnce(["chat", "w2"], lost);
  await askOnce(["chat", "w1"], done);
  await askOnce(["chat", "w1"], done);
  const [first, other, again, next] = keys;
  expect(again).toBe(first as string);
  expect(new Set([first, other, next]).size).toBe(3);
});

test("a refusal is not asked again with its key", async () => {
  const keys: string[] = [];
  const refused = async (key: string) => {
    keys.push(key);
    return ipcErr("permission-denied", "off there");
  };
  await askOnce(["fork"], refused);
  await askOnce(["fork"], refused);
  expect(new Set(keys).size).toBe(2);
});
