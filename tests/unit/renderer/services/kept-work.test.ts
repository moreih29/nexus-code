import { expect, test } from "bun:test";
import { createKeptWork } from "../../../../src/renderer/services/kept-work";
import { memoryKeptStorage } from "../../../helpers/kept-storage";

test("only the last value is written, and it is there in the next run", async () => {
  const { stored, storage } = memoryKeptStorage();
  const work = createKeptWork(storage);
  let reads = 0;
  for (const text of ["a", "ab", "abc"]) {
    work.keep("draft", "tab", () => {
      reads++;
      return text;
    });
  }
  work.keep("queue", "tab", () => ["one"]);
  await work.flush();
  expect(reads).toBe(1);
  expect([...stored]).toEqual([
    ["draft:tab", "abc"],
    ["queue:tab", ["one"]],
  ]);

  const next = createKeptWork(storage);
  await next.load();
  expect(next.get("draft", "tab")).toBe("abc");
  expect(next.all("queue")).toEqual([["tab", ["one"]]]);
  next.forget("draft", "tab");
  expect(next.get("draft", "tab")).toBeUndefined();
  await next.flush();
  expect([...stored.keys()]).toEqual(["queue:tab"]);
});

test("one value that cannot be stored does not hold back the others", async () => {
  const { stored, storage } = memoryKeptStorage();
  const work = createKeptWork(storage);
  work.keep("draft", "bad", () => ({ run() {} }));
  work.keep("draft", "good", () => "text");
  await work.flush();
  expect([...stored]).toEqual([["draft:good", "text"]]);
});

test("a storage that cannot be read starts empty and is written again later", async () => {
  const { stored, storage } = memoryKeptStorage();
  const work = createKeptWork({ ...storage, read: () => Promise.reject(new Error("blocked")) });
  await work.load();
  expect(work.all("draft")).toEqual([]);
  work.keep("draft", "tab", () => "text");
  await work.flush();
  expect(stored.size).toBe(1);
});
