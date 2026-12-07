import { describe, expect, test } from "bun:test";
import { ChatPanelSchema, MAX_PANEL_RESULTS } from "../../../../../packages/remote-protocol/src";
import type {
  ChatItem,
  ChatModel,
  ToolCall,
} from "../../../../../src/renderer/services/chat/model";
import { emptyModel } from "../../../../../src/renderer/services/chat/model";
import { emptyTabState } from "../../../../../src/renderer/services/chat/store";
import { chatPanelOf } from "../../../../../src/renderer/services/remote/chat-panel";
import {
  givenResultsOf,
  panelResultsOf,
  shownResultsOf,
} from "../../../../../src/renderer/services/remote/chat-results";

const call = (id: string, name: string, input: unknown, result?: Partial<ToolCall["result"]>) =>
  ({
    id,
    name,
    input,
    status: "done",
    parentToolUseId: null,
    ...(result ? { result: { text: "", isError: false, images: [], ...result } } : {}),
  }) as ToolCall;

const answer = (key: string, text: string) =>
  ({ kind: "assistant", key, blocks: [{ type: "text", text }] }) as unknown as ChatItem;

const tools: Record<string, ToolCall> = {
  w: call("w", "Write", { file_path: "/p/out/chart.png" }, { structured: { type: "create" } }),
  send: call("send", "SendUserFile", { files: ["/p/report.pdf"] }),
  page: call(
    "page",
    "Artifact",
    { action: "publish", file_path: "/p/site/index.html", title: "Site" },
    { text: "Published https://claude.ai/artifact/abc" },
  ),
};

const items = [
  answer("a1", "Read [notes](./notes.md#top) and https://example.com/a"),
  answer("a2", "The page is at https://claude.ai/artifact/abc"),
];

function sourceOf(model: Partial<ChatModel>, cwd?: string, history?: ChatModel) {
  return {
    agent: "claude" as const,
    title: "T",
    ...(cwd !== undefined ? { cwd } : {}),
    chat: {
      ...emptyTabState(),
      model: { ...emptyModel(), ...model } as ChatModel,
      ...(history ? { history } : {}),
    },
  };
}

describe("a chat's results in its panel", () => {
  test("list what the desktop panel lists, pages first, each newest first", () => {
    const panel = chatPanelOf(sourceOf({ items, tools }, "/p"));
    expect(ChatPanelSchema.parse(panel).results).toEqual(panel.results);
    expect(panel.results).toEqual([
      {
        kind: "page",
        toolUseId: "page",
        file: "/p/site/index.html",
        url: "https://claude.ai/artifact/abc",
        title: "Site",
      },
      { kind: "url", url: "https://example.com/a", source: { kind: "answer", itemKey: "a1" } },
      {
        kind: "file",
        target: "./notes.md#top",
        created: false,
        source: { kind: "answer", itemKey: "a1" },
      },
      {
        kind: "file",
        target: "/p/report.pdf",
        created: false,
        source: { kind: "tool", toolUseId: "send" },
      },
      {
        kind: "file",
        target: "/p/out/chart.png",
        created: true,
        source: { kind: "tool", toolUseId: "w" },
      },
    ]);
    expect(panel.resultsTruncated).toBeUndefined();
  });

  test("reach back into the history before the live part", () => {
    const history = { ...emptyModel(), items: [answer("old", "See https://example.com/old")] };
    const panel = chatPanelOf(sourceOf({ items: [] }, "/p", history));
    expect(panel.results).toEqual([
      { kind: "url", url: "https://example.com/old", source: { kind: "answer", itemKey: "h-old" } },
    ]);
  });

  test("are left out where the chat's folder is not known, as in the app's own panel", () => {
    expect(chatPanelOf(sourceOf({ items, tools })).results).toBeUndefined();
  });

  test("keep the first ones and say so when there are too many", () => {
    const many = Array.from({ length: MAX_PANEL_RESULTS + 5 }, (_, i) =>
      answer(`a${i}`, `https://example.com/${i}`),
    );
    const panel = chatPanelOf(sourceOf({ items: many }, "/p"));
    expect(panel.results).toHaveLength(MAX_PANEL_RESULTS);
    expect(panel.results?.[0]).toMatchObject({
      url: `https://example.com/${MAX_PANEL_RESULTS + 4}`,
    });
    expect(panel.resultsTruncated).toBe(true);
  });

  test("are worked out once while the conversation stays the same", () => {
    const model = { items, tools };
    const first = chatPanelOf(sourceOf(model, "/p"));
    expect(chatPanelOf(sourceOf(model, "/p")).results).toBe(first.results);
    expect(chatPanelOf(sourceOf({ ...model, items: [...items] }, "/p")).results).not.toBe(
      first.results,
    );
  });

  test("read back on another desktop show the same list", () => {
    const sent = panelResultsOf(shownResultsOf(items, tools, "/p"));
    expect(panelResultsOf(givenResultsOf(sent.results ?? []))).toEqual(sent);
  });
});
