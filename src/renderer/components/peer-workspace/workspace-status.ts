import type { RemoteSession } from "../../../../packages/remote-protocol/src/rpc";
import type { ClaudeStatus } from "../../../shared/claude/status";
import { STATUS_PRIORITY } from "../../state/stores/claude-status";
import { cardPreview } from "../workbench/card-preview";

export function peerSessionStatus(session: RemoteSession): ClaudeStatus {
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

export function peerWorkspaceStatus(
  sessions: readonly RemoteSession[],
  workspaceIds: ReadonlySet<string>,
): ClaudeStatus | null {
  let shown: ClaudeStatus | null = null;
  for (const session of sessions) {
    if (!workspaceIds.has(session.workspaceId)) continue;
    const status = peerSessionStatus(session);
    if (status !== "idle" && (shown === null || STATUS_PRIORITY[status] > STATUS_PRIORITY[shown]))
      shown = status;
  }
  return shown;
}

export function peerWorkspacePreview(
  sessions: readonly RemoteSession[],
  workspaceIds: ReadonlySet<string>,
  status: ClaudeStatus | null,
  messageOf: (session: RemoteSession) => string | undefined,
): string | null {
  const entries = sessions
    .filter(({ workspaceId }) => workspaceIds.has(workspaceId))
    .map((session) => ({
      status: peerSessionStatus(session),
      message: messageOf(session),
      since: session.since ?? 0,
    }));
  return cardPreview(entries, status && { status, estimated: false });
}
