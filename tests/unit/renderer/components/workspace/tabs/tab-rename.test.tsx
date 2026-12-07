import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { Tabs as RadixTabs } from "radix-ui";
import { act } from "react";
import { TabItem } from "../../../../../../src/renderer/components/workspace/tabs/tab-item";
import { useTabEditingStore } from "../../../../../../src/renderer/state/stores/tab-editing";
import { type Tab, useTabsStore } from "../../../../../../src/renderer/state/stores/tabs";
import { withTestDom } from "../../../../../helpers/test-dom";

const tab = {
  id: "t1",
  type: "terminal",
  title: "shell",
  isPreview: false,
  isPinned: false,
  props: { workspaceId: "w1", cwd: "/tmp" },
} as unknown as Tab;

describe("renaming a terminal tab", () => {
  const frame = globalThis.requestAnimationFrame;
  const cancelFrame = globalThis.cancelAnimationFrame;
  beforeAll(() => {
    globalThis.requestAnimationFrame = (run) => setTimeout(() => run(0), 0) as unknown as number;
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  });
  afterAll(() => {
    globalThis.requestAnimationFrame = frame;
    globalThis.cancelAnimationFrame = cancelFrame;
  });

  test("a rename cancelled before the field loses focus keeps the old name", async () => {
    const renameTab = mock(() => {});
    const original = useTabsStore.getState().renameTab;
    useTabsStore.setState({ renameTab });
    await withTestDom(async (host, root) => {
      await act(async () => {
        useTabEditingStore.getState().startEditing("t1");
        root.render(
          <RadixTabs.Root value="t1">
            <RadixTabs.List>
              <TabItem
                workspaceId="w1"
                leafId="l1"
                tab={tab}
                displayTitle="shell"
                onCloseTab={() => {}}
              />
            </RadixTabs.List>
          </RadixTabs.Root>,
        );
      });
      const input = host.querySelector("input");
      expect(input).not.toBeNull();
      await act(async () => {
        useTabEditingStore.getState().cancelEditing();
        const blur = document.createEvent("Event");
        blur.initEvent("focusout", true, true);
        input?.dispatchEvent(blur);
      });
      expect(renameTab).not.toHaveBeenCalled();
    });
    useTabsStore.setState({ renameTab: original });
  });
});
