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

test("a chat that failed says why in the app's language, whatever computer it runs on", () => {
  const failed = (last: string, kind: RemoteSession["kind"] = "claude") =>
    messageOf(session({ kind, state: "needs-you", failed: true, last }));
  expect(failed("the program exited")).toBe("Claude exited");
  expect(failed("the program exited (code 3)")).toBe("Claude exited");
  expect(failed("the program exited (signal SIGKILL)", "codex")).toBe("Codex exited");
  expect(failed("claude was not found where the workspace runs")).toStartWith(
    "Claude Code was not",
  );
  expect(failed("codex was not found where the workspace runs", "codex")).toStartWith(
    "Codex was not",
  );
  expect(failed("the turn failed")).toBe("Error");
  expect(failed("API Error: overloaded")).toBe("API Error: overloaded");
  expect(messageOf(session({ last: "the program exited" }))).toBe("the program exited");
});

test("the text beside another computer's workspace belongs to the status shown", () => {
  const ids = new Set(["w1"]);
  const rows = [asking, done, session({ workspaceId: "w2", state: "running", since: 30 })];
  const status = peerWorkspaceStatus(rows, ids);
  expect(status).toBe("permissionPending");
  expect(peerWorkspacePreview(rows, ids, status, messageOf)).toBe("Bash touch a.txt");
  expect(peerWorkspacePreview([done], ids, null, messageOf)).toBe("All tests pass.");
});
