import { describe, expect, test } from "bun:test";
import { revealAt } from "../../../../../src/renderer/components/chat/file-look-text";

function fakeEditor(lines: number) {
  const calls: unknown[] = [];
  return {
    calls,
    getModel: () =>
      ({ getLineCount: () => lines, getLineMaxColumn: () => 21 }) as unknown as ReturnType<
        Parameters<typeof revealAt>[0]["getModel"]
      >,
    setSelection: (range: unknown) => void calls.push(["select", range]),
    revealLineInCenter: (line: number) => void calls.push(["reveal", line]),
  };
}

describe("a quick look opened at a line", () => {
  test("selects the whole line when no column is given", () => {
    const editor = fakeEditor(40);
    revealAt(editor, 12, undefined);
    expect(editor.calls).toEqual([
      ["select", { startLineNumber: 12, startColumn: 1, endLineNumber: 12, endColumn: 21 }],
      ["reveal", 12],
    ]);
  });

  test("puts the caret at the given column", () => {
    const editor = fakeEditor(40);
    revealAt(editor, 3, 7);
    expect(editor.calls[0]).toEqual([
      "select",
      { startLineNumber: 3, startColumn: 7, endLineNumber: 3, endColumn: 7 },
    ]);
  });

  test("leaves the editor alone past the end of the file", () => {
    const editor = fakeEditor(5);
    revealAt(editor, 9, undefined);
    expect(editor.calls).toEqual([]);
  });
});
