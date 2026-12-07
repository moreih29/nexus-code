import { expect, test } from "bun:test";
import { createLineSplitter } from "../../../../../src/main/infra/agent/pipe-frames";

test("a listener that throws does not merge the chunk's later lines into the next one", () => {
  const lines: string[] = [];
  const splitter = createLineSplitter(
    (line) => {
      lines.push(line);
      if (line === "bad") throw new Error("listener failed");
    },
    () => {},
  );
  expect(() => splitter.push(Buffer.from("bad\ngood\npart"))).toThrow("listener failed");
  splitter.push(Buffer.from("ial\nnext\n"));
  expect(lines).toEqual(["bad", "good", "partial", "next"]);
});
