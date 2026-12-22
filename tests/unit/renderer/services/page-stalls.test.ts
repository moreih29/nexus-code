import { expect, test } from "bun:test";
import {
  noteStalls,
  type SlowEntry,
  STALL_MS,
  stallLine,
} from "../../../../src/renderer/services/page-stalls";

const FRAME: SlowEntry = {
  entryType: "long-animation-frame",
  startTime: 1000,
  duration: 2400,
  styleAndLayoutStart: 3100,
  scripts: [
    { duration: 40, invokerType: "event-listener", sourceURL: "" },
    {
      duration: 2000.4,
      sourceFunctionName: "render",
      sourceURL: "app://x/private/dir/index-abc.js?v=1",
      sourceCharPosition: 1234,
      forcedStyleAndLayoutDuration: 600,
    },
  ],
};

test("a held page names the longest scripts by file and place, without folders", () => {
  expect(stallLine(FRAME, { hidden: false, tabs: 12 })).toBe(
    "the page was held for 2400ms (hidden=false, tabs=12, style and layout 300ms, " +
      "scripts: render at index-abc.js:1234 2000ms (layout 600ms), event-listener 40ms)",
  );
  expect(stallLine({ ...FRAME, scripts: [] }, { hidden: false, tabs: 1 })).toContain(
    "no script seen",
  );
});

test("short, slept-through and doubled entries are left out", () => {
  const lines: string[] = [];
  const log = { log: (_level: string, _key: string, line: string) => void lines.push(line) };
  const task: SlowEntry = { entryType: "longtask", startTime: 0, duration: 3000 };
  const reported: string[] = [];
  const report = (line: string) => void reported.push(line);
  const visible = () => ({ hidden: false, tabs: 1 });
  noteStalls([{ ...FRAME, duration: STALL_MS - 1 }], log, visible, report);
  noteStalls([{ ...FRAME, duration: 500_000 }], log, visible, report);
  noteStalls([task], log, visible, report);
  expect(lines).toEqual([]);
  noteStalls([task], log, () => ({ hidden: true, tabs: 1 }), report);
  expect(lines).toEqual(["the page was held for 3000ms (hidden=true, tabs=1)"]);
  expect(reported).toEqual(lines);
});
