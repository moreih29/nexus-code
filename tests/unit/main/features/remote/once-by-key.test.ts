import { expect, test } from "bun:test";
import { KEYS_KEPT, OnceByKey } from "../../../../../src/main/features/remote/once-by-key";

test("a key asked twice is made once, while it is being made and after", async () => {
  const once = new OnceByKey();
  let made = 0;
  const make = async () => ++made;
  const both = await Promise.all([once.run(["phone", "a"], make), once.run(["phone", "a"], make)]);
  expect(both).toEqual([1, 1]);
  expect(await once.run(["phone", "a"], make)).toBe(1);
  expect(await once.run(["tablet", "a"], make)).toBe(2);
});

test("a failed one is made again, and the oldest is forgotten", async () => {
  const once = new OnceByKey();
  await expect(once.run(["a"], () => Promise.reject(new Error("no")))).rejects.toThrow("no");
  expect(await once.run(["a"], async () => "made")).toBe("made");
  for (let i = 0; i < KEYS_KEPT; i++) await once.run([`k${i}`], async () => i);
  expect(await once.run(["a"], async () => "again")).toBe("again");
});
