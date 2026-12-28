import i18next from "i18next";
import type { IpcResult } from "../../../shared/ipc/result";
import { ipcCallResult, ipcSettled } from "../../ipc/client";
import { shownFailure } from "../../services/chat/failure-text";
import { sentToPeerChat } from "../../services/remote/peer-chat-sent";
import { showToast } from "../ui/toast";
import { asked } from "./remote-goal-bar";

type ChatRef = { deviceId: string; workspaceId: string; tabId: string };

export function told(sent: Promise<IpcResult<unknown>>): void {
  void ipcSettled(sent).then((result) => {
    if (!result.ok) {
      showToast({
        kind: "error",
        message: i18next.t("agentView.remote.failed", { message: shownFailure(result.message) }),
      });
    }
  });
}

export function remotePanelCalls(
  ref: ChatRef,
  {
    claude,
    codexCompacts,
    refreshesMcp,
    remoteControl,
  }: { claude: boolean; codexCompacts: boolean; refreshesMcp: boolean; remoteControl: boolean },
) {
  return {
    onCompact: claude
      ? () =>
          told(
            sentToPeerChat(ref, () =>
              ipcCallResult("remote", "peerChatSend", { ...ref, text: "/compact" }),
            ),
          )
      : codexCompacts
        ? () =>
            asked(
              sentToPeerChat(ref, () =>
                ipcCallResult("remote", "peerChatCommand", { ...ref, name: "compact", args: "" }),
              ),
            )
        : undefined,
    onStopTask: claude
      ? (taskId: string) => told(ipcCallResult("remote", "peerChatStopTask", { ...ref, taskId }))
      : undefined,
    onRefreshMcp: refreshesMcp
      ? () =>
          asked(
            ipcCallResult("remote", "peerChatCommand", { ...ref, name: "mcp", args: "refresh" }),
          )
      : undefined,
    onStopRun: (runId: string) =>
      told(ipcCallResult("remote", "peerChatStopRun", { ...ref, runId })),
    ...(remoteControl
      ? {
          onRemoteControl: (enabled: boolean) =>
            asked(ipcCallResult("remote", "peerChatRemoteControl", { ...ref, enabled })),
        }
      : {}),
  };
}
