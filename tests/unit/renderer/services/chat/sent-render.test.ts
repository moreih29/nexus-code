import { describe, expect, test } from "bun:test";
import type { ToolCall } from "../../../../../src/renderer/services/chat/model";
import { filesToRender, sentToRender } from "../../../../../src/renderer/services/chat/sent-render";

const send = (
  id: string,
  input: Record<string, unknown>,
  status: ToolCall["status"] = "done",
  isError = false,
): ToolCall =>
  ({
    id,
    name: "SendUserFile",
    status,
    input,
    parentToolUseId: null,
    result: { text: "", isError, images: [] },
  }) as ToolCall;

describe("filesToRender", () => {
  test("renders every file the call asks to render", () => {
    const tool = send("s", { files: ["out/report.md", "/tmp/a.csv"], display: "render" });
    expect(filesToRender(tool, "/p")).toEqual(["/p/out/report.md", "/tmp/a.csv"]);
  });

  test("with no display, renders only pictures, PDFs and HTML pages", () => {
    const tool = send("s", {
      files: ["a.png", "b.svg", "c.pdf", "d.html", "e.md", "f.ts", "g.xlsx"],
    });
    expect(filesToRender(tool, "/p")).toEqual(["/p/a.png", "/p/b.svg", "/p/c.pdf", "/p/d.html"]);
  });

  test("opens nothing for attach, a failed call or another tool", () => {
    expect(filesToRender(send("s", { files: ["a.png"], display: "attach" }), "/p")).toEqual([]);
    expect(filesToRender(send("s", { files: ["a.png"] }, "done", true), "/p")).toEqual([]);
    expect(filesToRender({ ...send("s", { files: ["a.png"] }), name: "Read" }, "/p")).toEqual([]);
  });
});

describe("sentToRender", () => {
  test("opens a call only once it finishes while watched", () => {
    const watched = new Set<string>();
    const before = { s: send("s", { files: ["a.png"] }, "running") };
    expect(sentToRender(watched, before, "/p")).toEqual([]);
    const after = { s: send("s", { files: ["a.png"] }) };
    expect(sentToRender(watched, after, "/p")).toEqual(["/p/a.png"]);
    expect(sentToRender(watched, after, "/p")).toEqual([]);
  });

  test("never opens a call that was already done when first seen", () => {
    const watched = new Set<string>();
    expect(sentToRender(watched, { s: send("s", { files: ["a.png"] }) }, "/p")).toEqual([]);
  });

  test("forgets a call that ends in an error", () => {
    const watched = new Set<string>();
    sentToRender(watched, { s: send("s", { files: ["a.png"] }, "running") }, "/p");
    expect(sentToRender(watched, { s: send("s", { files: ["a.png"] }, "error") }, "/p")).toEqual(
      [],
    );
    expect(watched.size).toBe(0);
  });
});
