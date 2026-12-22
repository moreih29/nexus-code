import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DialogHeader } from "@/components/ui/dialog-header";
import { createPromptQueue, useResidualKeyboardClick } from "@/components/ui/prompt-queue";

interface RemoveWorkspaceRequest {
  name: string;
  unsavedCount: number;
  taskCount: number;
}

const prompts = createPromptQueue<RemoveWorkspaceRequest, boolean>(false);

export function showRemoveWorkspaceConfirm(
  name: string,
  unsavedCount = 0,
  taskCount = 0,
): Promise<boolean> {
  return prompts.ask({ name, unsavedCount, taskCount });
}

export function RemoveWorkspaceDialogRoot(): React.JSX.Element {
  const { t } = useTranslation();
  const active = prompts.useActive();
  const shown = prompts.useShown();
  const isResidualKeyboardClick = useResidualKeyboardClick(active);

  const answer =
    (confirmed: boolean) =>
    (e: React.MouseEvent): void => {
      if (isResidualKeyboardClick(e)) {
        e.preventDefault();
        return;
      }
      prompts.answer(confirmed);
    };

  const open = active !== null;

  const handleOpenChange = (next: boolean): void => {
    if (!next) prompts.dismiss(active);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} size="sm">
      <DialogHeader
        title={t("workspace.remove_title", { name: shown?.name ?? "" })}
        description={
          <>
            {t("workspace.remove_description")}
            {shown !== null && shown.taskCount > 0 && (
              <span className="mt-2 block text-foreground">
                {t("workspace.remove_tasks", { count: shown.taskCount })}
              </span>
            )}
            {shown !== null && shown.unsavedCount > 0 && (
              <span className="mt-2 block text-foreground">
                {t("workspace.remove_unsaved", { count: shown.unsavedCount })}
              </span>
            )}
          </>
        }
      />
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={answer(false)} autoFocus>
          {t("action.cancel")}
        </Button>
        <Button variant="default" size="sm" onClick={answer(true)}>
          {t("action.remove")}
        </Button>
      </div>
    </Dialog>
  );
}
