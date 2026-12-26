import { expect, mock, test } from "bun:test";
import { KeepAwake } from "../../../../../src/main/features/notes/keep-awake";

test("the computer stays awake while any window records", () => {
  const start = mock(() => 7);
  const stop = mock(() => {});
  const awake = new KeepAwake({ start, stop });
  awake.set(1, true);
  awake.set(1, true);
  awake.set(2, true);
  awake.set(1, false);
  expect(start).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalled();
  awake.set(2, false);
  awake.set(2, false);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledWith(7);
});
