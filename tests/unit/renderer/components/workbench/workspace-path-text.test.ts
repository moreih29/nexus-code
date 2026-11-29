import { expect, test } from "bun:test";
import { secondaryWorkspaceText } from "../../../../../src/renderer/components/workbench/workspace-path-text";
import type { WorkspaceMeta } from "../../../../../src/shared/types/workspace";

function local(rootPath: string): WorkspaceMeta {
  return { rootPath, location: { kind: "local", rootPath } } as WorkspaceMeta;
}

test("the sidebar shows the last two folders of a Windows local path", () => {
  expect(secondaryWorkspaceText(local("C:\\Users\\dev\\areas\\repo"))).toBe("areas/repo");
});

test("the sidebar shows the last two folders of a POSIX path", () => {
  expect(secondaryWorkspaceText(local("/Users/dev/areas/repo"))).toBe("areas/repo");
});
