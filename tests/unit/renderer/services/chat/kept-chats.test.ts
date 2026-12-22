import { afterEach, expect, test } from "bun:test";
import {
  draftFrom,
  draftToKeep,
  keepChats,
} from "../../../../../src/renderer/services/chat/kept-chats";
import { useChatStore } from "../../../../../src/renderer/services/chat/store";
import type { QueuedMessage } from "../../../../../src/renderer/services/chat/transport/queue";
import { createKeptWork } from "../../../../../src/renderer/services/kept-work";
import { memoryKeptStorage } from "../../../../helpers/kept-storage";

const key = "workspace:tab";
const message = (id: string, more: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id,
  text: id,
  images: [],
  ...more,
});
const add = (...items: QueuedMessage[]) =>
  useChatStore.getState().update(key, (prev) => ({ ...prev, queue: [...prev.queue, ...items] }));
const queue = () => useChatStore.getState().tabs[key]?.queue ?? [];

afterEach(() => useChatStore.getState().remove(key));

test("waiting messages come back after a restart, and none is sent by itself", async () => {
  const { stored, storage } = memoryKeptStorage();
  const before = createKeptWork(storage);
  const stop = keepChats(() => true, before);
  add(message("waiting", { afterTool: 3 }), message("sending", { status: "sending" }));
  await before.flush();
  stop();
  useChatStore.getState().remove(key);

  const after = createKeptWork(storage);
  await after.load();
  const stopAgain = keepChats(() => true, after);
  expect(queue().map(({ id, status, afterTool }) => ({ id, status, afterTool }))).toEqual([
    { id: "waiting", status: "failed", afterTool: undefined },
    { id: "sending", status: "unconfirmed", afterTool: undefined },
  ]);
  useChatStore.getState().remove(key);
  await after.flush();
  expect(stored.size).toBe(0);
  stopAgain();
});

test("work of a tab that is gone is dropped", async () => {
  const { stored, storage } = memoryKeptStorage([
    [`queue:${key}`, [message("a")]],
    [`draft:${key}`, { text: "typing", images: [], files: [], notes: [] }],
  ]);
  const work = createKeptWork(storage);
  await work.load();
  const stop = keepChats(() => false, work);
  await work.flush();
  expect(stored.size).toBe(0);
  expect(queue()).toEqual([]);
  stop();
});

test("a draft keeps its words and files, but not a file too large to copy", () => {
  const file = new File(["hello"], "a.txt");
  const large = Object.defineProperty(new File([], "big.bin"), "size", { value: 1e9 });
  const kept = draftToKeep({
    text: "typing",
    images: [],
    files: [
      { id: 4, file },
      { id: 5, file: large },
    ],
  });
  expect(kept?.files).toEqual([{ id: 4, file }]);
  expect(draftFrom(kept)).toEqual({ text: "typing", images: [], files: [{ id: -1, file }] });
  expect(draftToKeep({ text: " ", images: [], files: [] })).toBeUndefined();
  expect(draftFrom({ text: 1 })).toBeUndefined();
});
