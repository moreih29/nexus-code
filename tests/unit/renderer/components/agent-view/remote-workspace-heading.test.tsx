import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceHeading } from "../../../../../src/renderer/components/agent-view/remote-workspace-heading";

test("another computer's workspace and branch names are shown without format characters", () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceHeading, {
      name: "app‮txt.exe",
      workspace: {
        id: "w1",
        name: "app‮txt.exe",
        path: "/w",
        git: { branch: "main⁦x", ahead: 0, behind: 0, uncommitted: 0 },
      } as never,
    }),
  );
  expect(html).toContain("apptxt.exe");
  expect(html).toContain("mainx");
  expect(html).not.toMatch(/[‮⁦]/);
});
