import { expect, test } from "bun:test";
import { type Sodium, sodiumFrom } from "../../../../../src/main/features/remote/sodium";

test("a load that failed is tried again on the next use, and one that worked is kept", async () => {
  const lib = {} as Sodium;
  let loads = 0;
  const sodium = sodiumFrom(async () => {
    loads++;
    if (loads === 1) throw new Error("could not load");
    return lib;
  });
  await expect(sodium()).rejects.toThrow("could not load");
  expect(await sodium()).toBe(lib);
  expect(await sodium()).toBe(lib);
  expect(loads).toBe(2);
});
