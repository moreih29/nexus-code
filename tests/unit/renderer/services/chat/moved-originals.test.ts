import { expect, test } from "bun:test";
import { movedOriginals } from "../../../../../src/renderer/services/chat/moved-originals";

const AT = 1_000_000;
const moves = [{ from: "old", to: "copy", at: AT }];
const old = { sessionId: "old", lastModified: AT - 1 };
const copy = { sessionId: "copy", lastModified: AT + 60_000 };

test("the conversation left behind by a profile move is hidden while its copy is listed", () => {
  expect([...movedOriginals([copy, old], moves)]).toEqual(["old"]);
});

test("it is hidden when the copy is the conversation the list is opened from", () => {
  expect([...movedOriginals([old], moves, "copy")]).toEqual(["old"]);
});

test("it comes back when the copy is deleted", () => {
  expect(movedOriginals([old], moves).size).toBe(0);
});

test("it stays when it went on by itself after the move", () => {
  const wentOn = { sessionId: "old", lastModified: AT + 60_000 };
  expect(movedOriginals([copy, wentOn], moves).size).toBe(0);
});
