import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  closeAllTabs,
  closeSavedTabs,
} from "../../../../src/renderer/services/editor/save/close-tab";
import { canSplitTab, splitTab } from "../../../../src/renderer/services/split-tab";
import { openFilesAtZone, toggleTabPin } from "../../../../src/renderer/state/operations";
import { useFilesStore } from "../../../../src/renderer/state/stores/files";
import { useLayoutStore } from "../../../../src/renderer/state/stores/layout";
import { allLeaves } from "../../../../src/renderer/state/stores/layout/helpers";
import {
  type CreateTabArgs,
  type Tab,
  useTabsStore,
} from "../../../../src/renderer/state/stores/tabs";

const WS = "0b8f5c0e-52a5-4f6e-9a55-8a6f6c7c3f11";
const layout = () => useLayoutStore.getState().byWorkspace[WS]!;
const groups = () => allLeaves(layout().root).map((leaf) => leaf.tabIds);
const tabOf = (id: string) => useTabsStore.getState().byWorkspace[WS]?.[id];

function add(args: CreateTabArgs): Tab {
  const tab = useTabsStore.getState().createTab(WS, args);
  useLayoutStore.getState().attachTab(WS, layout().activeGroupId, tab.id);
  return tab;
}
const file = (filePath: string) => add({ type: "editor", props: { workspaceId: WS, filePath } });
const note = () => add({ type: "note", props: { noteId: crypto.randomUUID() } });

beforeEach(() => {
  useLayoutStore.getState().ensureLayout(WS);
});

afterEach(() => {
  useLayoutStore.getState().closeAllForWorkspace(WS);
  useTabsStore.getState().closeAllForWorkspace(WS);
  useFilesStore.getState().closeAllForWorkspace(WS);
});

describe("splitTab", () => {
  it("opens a file again beside itself", () => {
    const tab = file("/repo/a.ts");

    splitTab(WS, layout().activeGroupId, tab.id, "horizontal");

    const [left, right] = groups();
    expect(left).toEqual([tab.id]);
    expect(tabOf(right![0]!)).toMatchObject({ type: "editor", props: { filePath: "/repo/a.ts" } });
  });

  it("moves a tab that cannot be open twice into the new split", () => {
    const stays = file("/repo/a.ts");
    const moved = note();

    splitTab(WS, layout().activeGroupId, moved.id, "vertical");

    expect(layout().root).toMatchObject({ kind: "split", orientation: "vertical" });
    expect(groups()).toEqual([[stays.id], [moved.id]]);
  });

  it("leaves the only tab of a group where it is when it cannot be open twice", () => {
    const only = note();

    splitTab(WS, layout().activeGroupId, only.id, "horizontal");

    expect(groups()).toEqual([[only.id]]);
    expect(canSplitTab("note", 1)).toBe(false);
    expect(canSplitTab("editor", 1)).toBe(true);
  });
});

describe("closing many tabs", () => {
  it.each([
    ["all", closeAllTabs],
    ["saved", closeSavedTabs],
  ] as const)("keeps the pinned tab when closing %s", async (_name, close) => {
    const pinned = file("/repo/pinned.ts");
    file("/repo/a.ts");
    file("/repo/b.ts");
    toggleTabPin(WS, pinned.id);

    await close(WS, groups()[0]!);

    expect(groups()).toEqual([[pinned.id]]);
  });
});

describe("openFilesAtZone", () => {
  it("opens every dropped file in the new split and skips folders", () => {
    useFilesStore.getState().initTree(WS, "/repo", []);
    useFilesStore.getState().setChildren(WS, "/repo", [{ name: "src", type: "dir" }]);
    const first = file("/repo/first.ts");

    openFilesAtZone(WS, ["/repo/src", "/repo/a.ts", "/repo/b.ts"], {
      groupId: layout().activeGroupId,
      zone: "right",
    });

    const [left, right] = groups();
    expect(left).toEqual([first.id]);
    expect(right!.map((id) => tabOf(id)?.title)).toEqual(["a.ts", "b.ts"]);
  });

  it("keeps dropped files in order at the place they were dropped", () => {
    file("/repo/first.ts");
    file("/repo/last.ts");

    openFilesAtZone(WS, ["/repo/a.ts", "/repo/b.ts"], {
      groupId: layout().activeGroupId,
      zone: "center",
      index: 1,
    });

    expect(groups()[0]!.map((id) => tabOf(id)?.title)).toEqual([
      "first.ts",
      "a.ts",
      "b.ts",
      "last.ts",
    ]);
  });
});
