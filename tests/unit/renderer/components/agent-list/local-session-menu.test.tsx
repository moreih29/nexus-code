import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { act } from "react";
import {
  LocalSessionMenu,
  LocalSessionMenus,
} from "../../../../../src/renderer/components/agent-list/local-session-menu";
import type { AgentSession } from "../../../../../src/renderer/services/agent-sessions/model";
import { renameSessionTab } from "../../../../../src/renderer/services/chat/rename-tab";
import { type Tab, useTabsStore } from "../../../../../src/renderer/state/stores/tabs";
import { withTestDom } from "../../../../helpers/test-dom";

const WS = "ws-local-menu";
const session = { key: "k", workspaceId: WS, tabId: "t1", title: "Old" } as AgentSession;

function putTab(): void {
  const tab = {
    id: "t1",
    type: "claude",
    title: "Old",
    defaultTitle: "Claude",
    isPreview: false,
    isPinned: false,
    props: { cwd: "/p" },
  } as unknown as Tab;
  useTabsStore.setState((s) => ({ byWorkspace: { ...s.byWorkspace, [WS]: { t1: tab } } }));
}

describe("the menu of a session on this computer", () => {
  const before = useTabsStore.getState().byWorkspace;
  beforeAll(putTab);
  afterAll(() => useTabsStore.setState({ byWorkspace: before }));

  test("a row of the list is a right-click target", async () => {
    await withTestDom(async (host, root) => {
      await act(async () => {
        root.render(
          <LocalSessionMenus>
            <LocalSessionMenu session={session}>
              <div id="row">Old</div>
            </LocalSessionMenu>
          </LocalSessionMenus>,
        );
      });
      expect(host.querySelector("#row")?.getAttribute("data-state")).toBe("closed");
    });
  });

  test("a row outside a list that can rename has no menu", async () => {
    await withTestDom(async (host, root) => {
      await act(async () => {
        root.render(
          <LocalSessionMenu session={session}>
            <div id="row">Old</div>
          </LocalSessionMenu>,
        );
      });
      expect(host.querySelector("#row")?.hasAttribute("data-state")).toBe(false);
    });
  });

  test("a rename gives the tab the name, without the spaces around it", () => {
    renameSessionTab(WS, "t1", "  Deploy  ");
    expect(useTabsStore.getState().byWorkspace[WS]?.t1?.title).toBe("Deploy");
  });
});
