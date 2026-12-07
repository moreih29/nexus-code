import { describe, expect, test } from "bun:test";
import {
  ChatPanelSchema,
  FileLinkSourceSchema,
  MAX_PANEL_RESULTS,
} from "../../../../packages/remote-protocol/src";

const panel = {
  todos: [],
  tasks: [],
  agents: [],
  changedFiles: [],
  context: null,
  goal: null,
};

const results = [
  {
    kind: "page",
    toolUseId: "toolu_1",
    file: "/src/app/report.html",
    url: "https://claude.ai/artifact/abc",
    title: "Report",
  },
  {
    kind: "file",
    target: "out/chart.png",
    created: true,
    source: { kind: "tool", toolUseId: "toolu_2" },
  },
  {
    kind: "file",
    target: "notes.md",
    href: "./notes.md#top",
    created: false,
    source: { kind: "answer", itemKey: "a-1" },
  },
  { kind: "url", url: "https://example.com/a", source: { kind: "answer", itemKey: "a-1" } },
];

describe("a chat panel's results", () => {
  test("are read with the panel, and a panel without them still reads", () => {
    expect(ChatPanelSchema.parse({ ...panel, results, resultsTruncated: true })).toMatchObject({
      results,
      resultsTruncated: true,
    });
    expect(ChatPanelSchema.parse(panel).results).toBeUndefined();
  });

  test("name their source as a file link does, so it opens the same way", () => {
    for (const entry of results) {
      if (entry.kind !== "page")
        expect(FileLinkSourceSchema.parse(entry.source)).toEqual(entry.source);
    }
  });

  test("that are malformed or too many are dropped, not the panel", () => {
    const bad = ChatPanelSchema.parse({ ...panel, results: [{ kind: "file", target: "" }] });
    expect(bad.results).toBeUndefined();
    const many = Array.from({ length: MAX_PANEL_RESULTS + 1 }, () => results[3]);
    expect(ChatPanelSchema.parse({ ...panel, results: many }).results).toBeUndefined();
    expect(ChatPanelSchema.parse({ ...panel, results: many.slice(1) }).results).toHaveLength(
      MAX_PANEL_RESULTS,
    );
  });
});
