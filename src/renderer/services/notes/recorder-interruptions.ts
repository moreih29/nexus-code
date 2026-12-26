import { ipcListen } from "../../ipc/client";
import { tasksOf, useWorkspacesStore } from "../../state/stores/workspaces";
import { registerWorkspaceCleanup } from "../../state/workspace-cleanup";
import { dropRecording, endRecording, pauseRecording } from "./recorder";
import { message, tellInterrupted } from "./recorder-media";
import { useRecorderStore } from "./recorder-state";

export async function finishRecordingIn(workspaceId: string): Promise<void> {
  const { phase, workspaceId: recording } = useRecorderStore.getState();
  if (phase === "idle" || !recording) return;
  const tasks = tasksOf(useWorkspacesStore.getState().workspaces, workspaceId);
  if (recording === workspaceId || tasks.some((task) => task.id === recording))
    await endRecording();
}

export function watchRecordingInterruptions(): () => void {
  const stops = [
    ipcListen("system", "sleeping", ({ at }) => {
      const { phase } = useRecorderStore.getState();
      if (phase !== "recording" && phase !== "starting") return;
      pauseRecording(at);
      tellInterrupted("warning", "paused", message("interrupted.sleep"));
    }),
    registerWorkspaceCleanup((id) => {
      const { phase, workspaceId, noteId } = useRecorderStore.getState();
      if (phase === "idle" || workspaceId !== id || !noteId) return;
      dropRecording(workspaceId, noteId);
      tellInterrupted("warning", "stopped", message("interrupted.workspace"));
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
