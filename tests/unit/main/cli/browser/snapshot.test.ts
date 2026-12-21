import { describe, expect, test } from "bun:test";
import {
  type AxNode,
  buildSnapshot,
  frameKey,
  type SnapshotTree,
} from "../../../../../src/main/features/cli/browser/snapshot";

function node(
  nodeId: string,
  role: string,
  name: string,
  childIds: string[] = [],
  backendDOMNodeId?: number,
  parentId?: string,
): AxNode {
  return {
    nodeId,
    ignored: false,
    role: { value: role },
    name: { value: name },
    childIds,
    ...(parentId === undefined ? {} : { parentId }),
    ...(backendDOMNodeId === undefined ? {} : { backendDOMNodeId }),
  };
}

const main: SnapshotTree = {
  nodes: [
    { ...node("1", "RootWebArea", "Page", ["2", "3", "6"], 1) },
    node("2", "heading", "Editor", [], 2, "1"),
    node("3", "main", "", ["4", "5"], 3, "1"),
    node("4", "button", "Save", [], 4, "3"),
    node("5", "Iframe", "Rich text", [], 5, "3"),
    node("6", "contentinfo", "", ["7"], 6, "1"),
    node("7", "link", "Help", [], 7, "6"),
  ].map((n, i) => (i === 0 ? { ...n, parentId: undefined } : n)) as AxNode[],
};

const sameProcess: SnapshotTree = {
  nodes: [
    node("1", "RootWebArea", "", ["2"], 50),
    node("2", "paragraph", "", ["3"], 51, "1"),
    node("3", "StaticText", "Your content goes here.", [], 52, "2"),
  ],
};

const outOfProcess: SnapshotTree = {
  session: "S1",
  nodes: [node("1", "RootWebArea", "", ["2"], 9), node("2", "button", "Pay", [], 10, "1")],
};

describe("snapshots", () => {
  test("a frame's page goes under its iframe, with refs that know where they are", () => {
    const frames = new Map([[frameKey(undefined, 5), sameProcess]]);
    const snap = buildSnapshot(main, { maxLines: 100, frames });
    expect(snap.text).toBe(
      [
        '- heading "Editor" [ref=e1]',
        "- main [ref=e2]",
        '  - button "Save" [ref=e3]',
        '  - Iframe "Rich text" [ref=e4]',
        "    - text: Your content goes here.",
        "- contentinfo [ref=e5]",
        '  - link "Help" [ref=e6]',
      ].join("\n"),
    );
    expect(snap.refs.get("e3")).toEqual({ backendNodeId: 4, role: "button", name: "Save" });
    expect(snap.refs.get("e4")).toEqual({ backendNodeId: 5, role: "Iframe", name: "Rich text" });
  });

  test("a frame in another process keeps its session", () => {
    const frames = new Map([[frameKey(undefined, 5), outOfProcess]]);
    const snap = buildSnapshot(main, { maxLines: 100, frames });
    expect(snap.text).toContain('  - Iframe "Rich text" [ref=e4]\n    - button "Pay" [ref=e5]');
    expect(snap.refs.get("e5")).toEqual({
      backendNodeId: 10,
      role: "button",
      name: "Pay",
      session: "S1",
      framed: true,
    });
  });

  test("--find keeps matching lines and what they are in, and counts what does not fit", () => {
    const frames = new Map([[frameKey(undefined, 5), outOfProcess]]);
    const found = buildSnapshot(main, { maxLines: 100, frames, find: "pay" });
    expect(found.text).toBe(
      ["- main [ref=e2]", '  - Iframe "Rich text" [ref=e4]', '    - button "Pay" [ref=e5]'].join(
        "\n",
      ),
    );
    expect(found.refs.get("e7")).toBeDefined();
    const cut = buildSnapshot(main, { maxLines: 1, frames, find: "pay" });
    expect(cut.text).toBe("- main [ref=e2]");
    expect(cut.omitted).toBe(2);
    expect(buildSnapshot(main, { maxLines: 100, find: "nothing" }).text).toBe("");
  });

  test("--within takes several elements, one after another, frames included", () => {
    const frames = new Map([[frameKey(undefined, 5), outOfProcess]]);
    const snap = buildSnapshot(main, {
      maxLines: 100,
      frames,
      within: [{ backendNodeId: 7 }, { backendNodeId: 10, session: "S1" }],
    });
    expect(snap.text).toBe(['- link "Help" [ref=e1]', '- button "Pay" [ref=e2]'].join("\n"));
    expect(snap.refs.get("e2")?.session).toBe("S1");
  });

  test("lines past --max-lines are counted, and their refs still work", () => {
    const snap = buildSnapshot(main, { maxLines: 2 });
    expect(snap.text.split("\n")).toHaveLength(2);
    expect(snap.omitted).toBe(4);
    expect(snap.refs.size).toBe(6);
  });
});
