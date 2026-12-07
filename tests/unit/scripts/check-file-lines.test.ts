import { describe, expect, test } from "bun:test";
import { fileLineProblems, lineCountOf, sourceFiles } from "../../../scripts/check-file-lines";

describe("the source file line limit", () => {
  test("counts lines, a last one without a newline too", () => {
    expect(lineCountOf("")).toBe(0);
    expect(lineCountOf("a")).toBe(1);
    expect(lineCountOf("a\nb\n")).toBe(2);
    expect(lineCountOf("a\nb")).toBe(2);
  });

  test("a file over the limit is told unless it is allowed its size", () => {
    const counts = new Map([
      ["src/small.ts", 500],
      ["src/new-big.ts", 501],
      ["src/old-big.ts", 700],
    ]);
    expect(fileLineProblems(counts, { "src/old-big.ts": 700 })).toEqual([
      "src/new-big.ts: 501 lines, over 500; split it",
    ]);
  });

  test("an allowed file may only shrink, and its entry goes down and away with it", () => {
    const allowed = {
      "src/grew.ts": 600,
      "src/shrank.ts": 600,
      "src/fits.ts": 600,
      "src/gone.ts": 600,
    };
    const counts = new Map([
      ["src/grew.ts", 601],
      ["src/shrank.ts", 550],
      ["src/fits.ts", 480],
    ]);
    expect(fileLineProblems(counts, allowed)).toEqual([
      "src/grew.ts: 601 lines, more than the 600 it may keep; split it",
      "src/shrank.ts: 550 lines; lower its entry in scripts/file-lines-allowed.json to 550",
      "src/fits.ts: 480 lines, within 500; take it off scripts/file-lines-allowed.json",
      "src/gone.ts: gone; take it off scripts/file-lines-allowed.json",
    ]);
  });

  test("looks at the app's and the packages' TypeScript, not tests or generated files", () => {
    expect(
      sourceFiles([
        "src/main/index.ts",
        "src/renderer/app.tsx",
        "packages/remote-protocol/src/rpc.ts",
        "packages/remote-protocol/dist/rpc.js",
        "tests/unit/a.test.ts",
        "src/shared/routes.generated.ts",
        "scripts/build-agent.ts",
      ]),
    ).toEqual(["src/main/index.ts", "src/renderer/app.tsx", "packages/remote-protocol/src/rpc.ts"]);
  });
});
