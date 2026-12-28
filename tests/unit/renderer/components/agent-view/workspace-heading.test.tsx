import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  WorkspaceHeading,
  type WorkspaceHeadingFacts,
  type WorkspaceHeadingState,
} from "../../../../../src/renderer/components/agent-view/workspace-heading";

const heading = (props: Partial<WorkspaceHeadingState> & WorkspaceHeadingFacts) =>
  renderToStaticMarkup(
    createElement(WorkspaceHeading, { workspaceId: "w1", worktree: false, ...props }),
  );

test("workspace and branch names are shown without format characters", () => {
  const html = heading({
    name: "app\u202etxt.exe",
    git: { branch: "main\u2066x", ahead: 0, behind: 0, uncommitted: 0 },
  });
  expect(html).toContain("apptxt.exe");
  expect(html).toContain("mainx");
  expect(html).not.toMatch(/[\u202e\u2066]/);
});

test("a branch named like its worktree is told once, with how far it stands from its upstream", () => {
  const html = heading({
    worktree: true,
    name: "feat",
    git: { branch: "feat", ahead: 2, behind: 1, uncommitted: 3 },
  });
  expect(html).toContain("↑2 ↓1 ●");
  expect(html.match(/>feat</g)).toHaveLength(1);
});

test("the task and terminal chips appear only when there is something behind them", () => {
  const chip = (count: number) => ({ count, open: false, toggle() {} });
  expect(heading({ name: "app" })).not.toContain("toggle");
  const html = heading({ name: "app", worktrees: chip(2), terminals: chip(3) });
  expect(html).toContain("workspace-worktrees-toggle");
  expect(html).toContain("workspace-terminals-toggle");
});
