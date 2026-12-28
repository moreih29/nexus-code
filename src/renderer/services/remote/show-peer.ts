import { shortId } from "../../../shared/util/short-id";
import { ipcCallResult } from "../../ipc/client";
import { useRemoteViewStore } from "../../state/stores/remote-view";
import { peerSessionState } from "./session-status";

export interface PeerSessionRef {
  readonly device: { readonly id: string; readonly name: string };
  readonly workspaceId: string;
  readonly tabId: string;
  readonly kind: "claude" | "codex" | "terminal";
  readonly title: string;
}

export async function showPeerSession(ref: PeerSessionRef): Promise<void> {
  const listed = await ipcCallResult("remote", "peerSessions", { deviceId: ref.device.id });
  const sessions = listed.ok ? listed.value.sessions : [];
  const matching = sessions.filter((session) => session.tabId === ref.tabId);
  const session =
    matching.find((session) => session.workspaceId === ref.workspaceId) ??
    (matching.length === 1 ? matching[0] : undefined);
  const workspaceId = session?.workspaceId ?? ref.workspaceId;
  const workspace = listed.ok
    ? listed.value.workspaces.find((w) => w.id === workspaceId)
    : undefined;
  useRemoteViewStore.getState().open({
    deviceId: ref.device.id,
    deviceName: ref.device.name,
    workspaceId,
    workspaceName: workspace?.name ?? shortId(workspaceId),
    path: workspace?.path ?? "",
    tabId: ref.tabId,
    kind: session?.kind ?? ref.kind,
    title: session?.title ?? ref.title,
    ...(session ? { state: session.state, status: peerSessionState(session) } : {}),
    ...(session?.profile ? { profile: session.profile } : {}),
    ...(session?.cwd ? { cwd: session.cwd } : {}),
  });
}
