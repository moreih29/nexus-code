import { expect, test } from "bun:test";
import { treeStep } from "../../../../../../src/renderer/components/files/file-tree/tree-step";

const rows = [
  { isDir: true, isExpanded: true, parent: -1 },
  { isDir: true, isExpanded: false, parent: 0 },
  { isDir: false, isExpanded: false, parent: 0 },
  null,
];
const step = (key: string, at: number, more = {}) =>
  treeStep({ key, ...more }, at, rows.length, (index) => rows[index] ?? null);

test("arrows, Home and End move between rows and pass over ones that are not entries", () => {
  expect(step("ArrowDown", 0)).toEqual({ kind: "move", to: 1 });
  expect(step("ArrowDown", 2)).toEqual({ kind: "stay" });
  expect(step("ArrowUp", 0)).toEqual({ kind: "stay" });
  expect(step("Home", 2)).toEqual({ kind: "move", to: 0 });
  expect(step("End", 0)).toEqual({ kind: "move", to: 2 });
});

test("left and right fold, unfold, and step between a folder and what is in it", () => {
  expect(step("ArrowRight", 0)).toEqual({ kind: "move", to: 1 });
  expect(step("ArrowRight", 1)).toEqual({ kind: "toggle" });
  expect(step("ArrowRight", 2)).toEqual({ kind: "stay" });
  expect(step("ArrowLeft", 0)).toEqual({ kind: "toggle" });
  expect(step("ArrowLeft", 1)).toEqual({ kind: "move", to: 0 });
});

test("other keys and shortcuts are left alone", () => {
  expect(step("a", 0)).toBeNull();
  expect(step("ArrowDown", 0, { metaKey: true })).toBeNull();
  expect(step("Enter", 2)).toEqual({ kind: "activate" });
});
