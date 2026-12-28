import { expect, test } from "bun:test";
import type { RemoteSession } from "../../../../../packages/remote-protocol/src/rpc";
import {
  peerWorkspacePreview,
  peerWorkspaceStatus,
} from "../../../../../src/renderer/components/peer-workspace/workspace-status";
import { remoteSessionMessage } from "../../../../../src/renderer/services/remote/session-message";

const session = (over: Partial<RemoteSession>): RemoteSession => ({
  workspaceId: "w1",
  tabId: "t1",
  kind: "claude",
  title: "Claude",
  state: "idle",
  ...over,
});

const asking = session({
  state: "needs-you",
  since: 10,
  last: "asks to run Bash touch a.txt",
  waiting: { kind: "permission", text: "Bash touch a.txt" },
});
const done = session({ tabId: "t2", state: "new-result", since: 20, last: "All tests pass." });

const messageOf = (row: RemoteSession) => remoteSessionMessage(row, "en");

test("a session that waits says what it waits for, not the line written for the CLI", () => {
  expect(messageOf(asking)).toBe("Bash touch a.txt");
  expect(
    messageOf(session({ last: "asks a question", waiting: { kind: "question" } })),
  ).not.toContain("asks a question");
  expect(messageOf(done)).toBe("All tests pass.");
});

test("the text beside another computer's workspace belongs to the status shown", () => {
  const ids = new Set(["w1"]);
  const rows = [asking, done, session({ workspaceId: "w2", state: "running", since: 30 })];
  const status = peerWorkspaceStatus(rows, ids);
  expect(status).toBe("permissionPending");
  expect(peerWorkspacePreview(rows, ids, status, messageOf)).toBe("Bash touch a.txt");
  expect(peerWorkspacePreview([done], ids, null, messageOf)).toBe("All tests pass.");
});
