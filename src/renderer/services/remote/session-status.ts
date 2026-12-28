import type { RemoteSession } from "../../../../packages/remote-protocol/src/rpc";
import type { ClaudeStatus } from "../../../shared/claude/status";

type ListedState = Pick<RemoteSession, "state" | "failed"> & {
  waiting?: { kind?: string };
};

export function peerSessionStatus(session: ListedState): ClaudeStatus {
  if (session.failed && session.state !== "ended") return "error";
  switch (session.state) {
    case "needs-you":
      return session.waiting?.kind === "permission" ? "permissionPending" : "needsInput";
    case "running":
      return "running";
    case "new-result":
      return "completed";
    default:
      return "idle";
  }
}

export function peerSessionState(session: ListedState): ClaudeStatus | "exited" {
  return session.state === "ended" ? "exited" : peerSessionStatus(session);
}
