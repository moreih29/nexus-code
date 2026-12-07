import { expect, test } from "bun:test";
import { parsePairs } from "../../../../../src/renderer/components/settings/panels/connection-pairs";

test("header names that differ only in case are refused", () => {
  expect(parsePairs("X-Org: a\nx-org: b", ":")).toBeNull();
  expect(parsePairs("X-Org: a\nX-Trace: b", ":")).toEqual({ "X-Org": "a", "X-Trace": "b" });
});

test("query names given twice are refused", () => {
  expect(parsePairs("a=1\na=2", "=")).toBeNull();
  expect(parsePairs("a=1\nA=2", "=")).toEqual({ a: "1", A: "2" });
});
