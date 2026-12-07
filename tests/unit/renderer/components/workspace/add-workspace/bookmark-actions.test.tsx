import { describe, expect, test } from "bun:test";
import { act } from "react";
import { MainListView } from "../../../../../../src/renderer/components/workspace/add-workspace/main-list-view";
import { ipcErr } from "../../../../../../src/shared/ipc/result";
import { withTestDom } from "../../../../../helpers/test-dom";

const bookmark = {
  id: "b1",
  kind: "local",
  absPath: "/work/app",
  label: null,
  favorite: false,
  lastUsedAt: 1,
};

function listWith(failing: string) {
  return {
    listen: () => () => {},
    cancel: () => {},
    call: (_channel: string, method: string) => {
      if (method === "list")
        return Promise.resolve(_channel === "folderBookmark" ? [bookmark] : []);
      if (method === failing) return Promise.resolve(ipcErr("permission-denied", "disk is full"));
      return Promise.resolve(undefined);
    },
  };
}

const props = {
  onWorkspaceCreated: async () => {},
  onClose: () => {},
  onSshServerList: () => {},
  onWslDistroList: () => {},
  onNewConnectionPrefill: () => {},
};

function errorShown(host: HTMLElement): boolean {
  return (host.querySelector("li")?.textContent ?? "") !== "app/work/app";
}

async function clickRowButton(host: HTMLElement, index: number) {
  const buttons = host.querySelectorAll("li button");
  await act(async () => {
    (buttons[index] as HTMLButtonElement).click();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("a saved folder in the add workspace list", () => {
  test("says so when it cannot be starred", async () => {
    await withTestDom(async (host, root) => {
      Object.assign(window, { ipc: listWith("setFavorite") });
      await act(async () => root.render(<MainListView {...props} />));
      expect(errorShown(host)).toBe(false);
      await clickRowButton(host, 1);
      expect(errorShown(host)).toBe(true);
    });
  });

  test("says so when it cannot be removed", async () => {
    await withTestDom(async (host, root) => {
      Object.assign(window, { ipc: listWith("remove") });
      await act(async () => root.render(<MainListView {...props} />));
      await clickRowButton(host, 2);
      expect(errorShown(host)).toBe(true);
      expect(host.querySelectorAll("li").length).toBe(1);
    });
  });

  test("lets the keyboard reach the star and remove buttons", async () => {
    await withTestDom(async (host, root) => {
      Object.assign(window, { ipc: listWith("none") });
      await act(async () => root.render(<MainListView {...props} />));
      const buttons = [...host.querySelectorAll("li button")];
      expect(buttons.length).toBe(3);
      expect(buttons.map((button) => button.getAttribute("tabindex"))).toEqual([null, null, null]);
    });
  });
});
