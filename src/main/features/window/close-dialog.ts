import { dialog } from "electron";
import { getMainT } from "../../i18n";
import { getActiveAppWindow } from "./app-windows";
import type { CloseLosses, CloseReason } from "./close-persistence";

export function closeQuestion(
  t: ReturnType<typeof getMainT>,
  reason: CloseReason,
  { recording, notesUnsaved, working }: CloseLosses,
) {
  const messages = [
    ...(recording ? [t("dialog:closing.recording")] : []),
    ...(notesUnsaved ? [t("dialog:closing.notesUnsaved")] : []),
    ...(working > 0 ? [t("dialog:closing.working", { count: working })] : []),
  ];
  const details = [
    ...(recording ? [t("dialog:closing.recordingDetail")] : []),
    ...(notesUnsaved ? [t("dialog:closing.notesUnsavedDetail")] : []),
    ...(working > 0 ? [t("dialog:closing.workingDetail")] : []),
  ];
  return {
    type: "warning" as const,
    message: messages.join("\n"),
    detail: details.join("\n"),
    buttons: [t(`dialog:closing.${reason}`), t("dialog:closing.cancel")],
    defaultId: 1,
    cancelId: 1,
  };
}

export async function askToClose(reason: CloseReason, losses: CloseLosses): Promise<boolean> {
  const question = closeQuestion(getMainT(), reason, losses);
  const win = getActiveAppWindow();
  const { response } = await (win
    ? dialog.showMessageBox(win, question)
    : dialog.showMessageBox(question));
  return response === 0;
}
