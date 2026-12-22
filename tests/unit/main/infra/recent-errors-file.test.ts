import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RECENT_ERROR_TTL_MS, RecentErrors } from "../../../../src/main/infra/recent-errors";
import { keepRecentErrors } from "../../../../src/main/infra/recent-errors-file";

let file: string;
let now: number;
const kept: Array<{ flush(): void }> = [];

beforeEach(() => {
  file = path.join(mkdtempSync(path.join(tmpdir(), "recent-errors-")), "recent-errors.json");
  now = 10 * RECENT_ERROR_TTL_MS;
});

afterEach(() => {
  for (const { flush } of kept.splice(0)) flush();
});

function run(version = "1.0.0", warn: (message: string) => void = () => {}, at = file) {
  const errors = new RecentErrors(() => now);
  const keeper = keepRecentErrors(errors, at, version, warn);
  kept.push(keeper);
  return { errors, flush: keeper.flush };
}

test("the next run lists what the last one recorded, with its age and count", () => {
  const first = run();
  first.errors.recordState("render", "page_held", undefined, "the page was held for 2400ms");
  first.errors.recordState("render", "page_held", undefined, "the page was held for 3100ms");
  first.errors.record("agent", "chat_exit:143");
  first.flush();
  now += 5_000;
  expect(run().errors.list()).toEqual([
    { ago: 5, area: "agent", code: "chat_exit:143" },
    {
      ago: 5,
      area: "render",
      code: "page_held",
      message: "the page was held for 3100ms",
      count: 2,
    },
  ]);
});

test("what is seven days old, from another version or from a set-back clock is not carried over", () => {
  const first = run();
  first.errors.record("api", "offline");
  first.flush();
  expect(run("1.0.1").errors.list()).toEqual([]);
  expect(existsSync(file)).toBe(false);

  first.errors.record("api", "timeout");
  first.flush();
  now -= 1;
  expect(run().errors.list()).toEqual([]);

  first.errors.record("api", "timeout");
  first.flush();
  now += RECENT_ERROR_TTL_MS + 2;
  expect(run().errors.list()).toEqual([]);
});

test("a broken file is dropped, and a folder that cannot be written warns once", () => {
  writeFileSync(file, "{oops");
  expect(run().errors.list()).toEqual([]);
  expect(existsSync(file)).toBe(false);

  const warn = mock();
  const { errors, flush } = run("1.0.0", warn, path.join(file, "missing", "x.json"));
  errors.record("api", "offline");
  flush();
  errors.record("api", "offline");
  flush();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(errors.list()).toHaveLength(1);
});

test("nothing is written until something is recorded", () => {
  run().flush();
  expect(existsSync(file)).toBe(false);
  const { errors, flush } = run();
  errors.record("api", "offline");
  flush();
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    version: "1.0.0",
    errors: [{ at: now, area: "api", code: "offline", count: 1 }],
  });
});
