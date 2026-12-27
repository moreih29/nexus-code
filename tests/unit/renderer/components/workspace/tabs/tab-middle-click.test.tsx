import { expect, mock, test } from "bun:test";
import { Tabs as RadixTabs } from "radix-ui";
import { act } from "react";
import { TabItem } from "../../../../../../src/renderer/components/workspace/tabs/tab-item";
import type { Tab } from "../../../../../../src/renderer/state/stores/tabs";
import { withTestDom } from "../../../../../helpers/test-dom";

const tab = {
  id: "t1",
  type: "terminal",
  title: "shell",
  isPreview: false,
  isPinned: false,
  props: { workspaceId: "w1", cwd: "/tmp" },
} as unknown as Tab;

function press(target: Element, type: string, button: number): Event {
  const event = document.createEvent("Event");
  event.initEvent(type, true, true);
  Object.defineProperty(event, "button", { value: button });
  target.dispatchEvent(event);
  return event;
}

test("a middle click on the close button closes the tab once and does not start autoscroll", async () => {
  const onCloseTab = mock((_id: string) => {});
  await withTestDom(async (host, root) => {
    await act(async () => {
      root.render(
        <RadixTabs.Root value="t1">
          <RadixTabs.List>
            <TabItem
              workspaceId="w1"
              leafId="l1"
              tab={tab}
              displayTitle="shell"
              onCloseTab={onCloseTab}
            />
          </RadixTabs.List>
        </RadixTabs.Root>,
      );
    });
    const close = host.querySelector("[data-tab-id] > button:not([role=tab])");
    if (!close) throw new Error("no close button");
    await act(async () => {
      expect(press(close, "mousedown", 1).defaultPrevented).toBe(true);
      press(close, "auxclick", 1);
    });
    expect(onCloseTab.mock.calls).toEqual([["t1"]]);
    await act(async () => {
      expect(press(close, "mousedown", 2).defaultPrevented).toBe(false);
      press(close, "auxclick", 2);
    });
    expect(onCloseTab).toHaveBeenCalledTimes(1);
  });
});
