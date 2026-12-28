import { expect, test } from "bun:test";
import { parseAnsi, withUrls } from "../../../../../src/renderer/services/terminal/ansi-runs";

test("an address keeps the looks of its parts and opens whole from each", () => {
  const runs = withUrls(parseAnsi("at \x1b[36mhttp://localhost:\x1b[1m3000\x1b[0m/x, ok"));
  const url = "http://localhost:3000/x";
  expect(runs.map((run) => [run.text, run.url])).toEqual([
    ["at ", undefined],
    ["http://localhost:", url],
    ["3000", url],
    ["/x", url],
    [", ok", undefined],
  ]);
  expect(runs[2]?.style.bold).toBe(true);
});

test("runs with no address are the ones given", () => {
  const runs = parseAnsi("plain \x1b[31mred\x1b[0m");
  expect(withUrls(runs)).toBe(runs);
});
