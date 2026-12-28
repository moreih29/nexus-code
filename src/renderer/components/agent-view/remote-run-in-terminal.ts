import i18next from "i18next";
import { isUnder } from "../../../shared/fs/relative-path";
import { ipcCallResult, ipcSettled } from "../../ipc/client";
import { shownFailure } from "../../services/chat/failure-text";
import { chatProfileIdThere } from "../../services/remote/room";
import {
  type OpenRemoteSession,
  openRemoteSession,
  type RemoteTarget,
} from "../../state/stores/remote-view";
import { showToast } from "../ui/toast";

async function peerProfileIdOf(target: RemoteTarget): Promise<string> {
  if (target.kind !== "claude" && target.kind !== "codex") {
    throw new Error("this chat's profile is not known here");
  }
  const result = await ipcCallResult("remote", "peerProfiles", {
    deviceId: target.deviceId,
    agent: target.kind,
  });
  if (!result.ok) throw new Error(result.message);
  return chatProfileIdThere(target.profile || undefined, result.value.profiles);
}

export function runInPeerTerminal(
  target: RemoteTarget,
  command: string,
  open: OpenRemoteSession = openRemoteSession,
): void {
  const folder =
    target.cwd && target.cwd !== target.path && isUnder(target.cwd, target.path)
      ? target.cwd
      : undefined;
  const failed = (message: string) =>
    showToast({
      kind: "error",
      message: i18next.t("agentView.remote.failed", { message: shownFailure(message) }),
    });
  void peerProfileIdOf(target).then(
    (profile) => openPeerTerminal(target, command, profile, folder, failed, open),
    (error: Error) => failed(error.message),
  );
}

function openPeerTerminal(
  target: RemoteTarget,
  command: string,
  profile: string,
  folder: string | undefined,
  failed: (message: string) => void,
  open: OpenRemoteSession,
): void {
  const { deviceId, workspaceId } = target;
  void ipcSettled(
    ipcCallResult("remote", "peerTerminalOpen", {
      deviceId,
      workspaceId,
      command,
      profile,
      ...(folder ? { folder } : {}),
    }),
  ).then((result) => {
    if (!result.ok) {
      failed(result.message);
      return;
    }
    const { profile: _theirs, cwd: _its, state: _was, ...rest } = target;
    open({
      ...rest,
      kind: "terminal",
      tabId: result.value.tabId,
      title: command,
    });
  });
}

export const CODEX_SIGN_IN = "codex login --device-auth";
