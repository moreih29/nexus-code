import { expect, test } from "bun:test";
import { barHeight } from "../../../../../src/renderer/components/notes/record-wave";

test("a bar stays within the row however loud or quiet it is", () => {
  expect([-1, 0, 0.5, 1, 3].map(barHeight)).toEqual([3, 3, 10, 16, 16]);
});
