import { expect, test } from "bun:test";
import { linesCutFromHead } from "../../../../../src/renderer/services/terminal/line-numbers";

const rows = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `row ${from + i}`);

test("counts the lines a full terminal dropped from its head", () => {
  expect(linesCutFromHead(rows(0, 500), rows(0, 500))).toBe(0);
  expect(linesCutFromHead(rows(0, 500), rows(0, 520))).toBe(0);
  expect(linesCutFromHead(rows(0, 500), rows(7, 507))).toBe(7);
  expect(linesCutFromHead(rows(7, 507), rows(0, 500))).toBe(-7);
});

test("the screen's own lines may have changed", () => {
  const redrawn = [...rows(12, 470), ...Array.from({ length: 40 }, () => "drawn again")];
  expect(linesCutFromHead(rows(0, 500), redrawn)).toBe(12);
});

test("a cleared terminal and an empty one cut nothing", () => {
  expect(linesCutFromHead(rows(0, 500), ["$ "])).toBe(0);
  expect(linesCutFromHead([], rows(0, 5))).toBe(0);
  expect(linesCutFromHead(rows(0, 5), [])).toBe(0);
});

test("lines that all read alike stay where they are", () => {
  const same = Array.from({ length: 300 }, () => "y");
  expect(linesCutFromHead(same, same)).toBe(0);
});
