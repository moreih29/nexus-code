import { afterEach, describe, expect, mock, test } from "bun:test";
import i18next from "i18next";
import { Dialog as RadixDialog } from "radix-ui";
import { act } from "react";
import type { DialogProps } from "../../../../../src/renderer/components/ui/dialog";
import { useTaskUIStore } from "../../../../../src/renderer/state/stores/task-ui";
import { useWorkspacesStore } from "../../../../../src/renderer/state/stores/workspaces";
import { withTestDom } from "../../../../helpers/test-dom";

mock.module("../../../../../src/renderer/components/ui/dialog", () => ({
  Dialog: ({ open, children }: DialogProps) => (
    <RadixDialog.Root open={open}>{open ? <section>{children}</section> : null}</RadixDialog.Root>
  ),
}));

const { NewTaskDialogRoot } = await import(
  "../../../../../src/renderer/components/workspace/new-task-dialog"
);

const WS = "123e4567-e89b-12d3-a456-426614174000";

afterEach(async () => {
  useTaskUIStore.setState({ newTaskParentId: null });
  useWorkspacesStore.setState({ workspaces: [] });
  await i18next.changeLanguage("en");
});

describe("new task dialog", () => {
  test("labels its fields in the language in use when it opens, not the one at startup", async () => {
    useWorkspacesStore.setState({
      workspaces: [
        {
          id: WS,
          name: "atlas-web",
          rootPath: "/work/atlas-web",
          location: { kind: "local", rootPath: "/work/atlas-web" },
          color: "auto",
          pinned: false,
          tabs: [],
          sortOrder: 0,
          pinnedSortOrder: 0,
        } as never,
      ],
    });
    await i18next.changeLanguage("ko");
    await withTestDom(async (host, root) => {
      await act(async () => root.render(<NewTaskDialogRoot />));
      await act(async () => {
        await i18next.changeLanguage("en");
      });
      await act(async () => useTaskUIStore.getState().openNewTask(WS));
      const text = host.textContent ?? "";
      expect(text).toContain("New task");
      expect(text).toContain("The branch is named after it.");
      expect(text).toContain("First prompt (optional)");
      expect(text).not.toContain("첫 프롬프트");
    });
  });
});
