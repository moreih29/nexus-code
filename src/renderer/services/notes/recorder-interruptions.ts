import { showToast } from "../../components/ui/toast";
import { ipcListen } from "../../ipc/client";
import { tasksOf, useWorkspacesStore } from "../../state/stores/workspaces";
import { registerWorkspaceCleanup } from "../../state/workspace-cleanup";
import { dropRecording, endRecording, pauseRecording } from "./recorder";
import { alertRecording, message } from "./recorder-media";
import { useRecorderStore } from "./recorder-state";

const TOLD_FOR_MS = 60_000;

export async function finishRecordingIn(workspaceId: string): Promise<void> {
  const { phase, workspaceId: recording } = useRecorderStore.getState();
  if (phase === "idle" || !recording) return;
  const tasks = tasksOf(useWorkspacesStore.getState().workspaces, workspaceId);
  if (recording === workspaceId || tasks.some((task) => task.id === recording))
    await endRecording();
}

function tell(kind: "paused" | "stopped", key: string): void {
  const text = message(key);
  showToast({ kind: "warning", durationMs: TOLD_FOR_MS, message: text });
  alertRecording(kind, text);
}

export function watchRecordingInterruptions(): () => void {
  const stops = [
    ipcListen("system", "sleeping", ({ at }) => {
      const { phase } = useRecorderStore.getState();
      if (phase !== "recording" && phase !== "starting") return;
      pauseRecording(at);
      tell("paused", "interrupted.sleep");
    }),
    registerWorkspaceCleanup((id) => {
      const { phase, workspaceId, noteId } = useRecorderStore.getState();
      if (phase === "idle" || workspaceId !== id || !noteId) return;
      dropRecording(workspaceId, noteId);
      tell("stopped", "interrupted.workspace");
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
