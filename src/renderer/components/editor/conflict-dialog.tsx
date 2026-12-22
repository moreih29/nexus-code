import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DialogHeader } from "@/components/ui/dialog-header";
import { createPromptQueue } from "@/components/ui/prompt-queue";

export type ConflictResolutionChoice = "overwrite" | "reload" | "cancel";

const prompts = createPromptQueue<{ filename: string; deleted: boolean }, ConflictResolutionChoice>(
  "cancel",
);
const resolveActive = prompts.answer;

export function showConflictResolution(
  filename: string,
  deleted: boolean,
): Promise<ConflictResolutionChoice> {
  return prompts.ask({ filename, deleted });
}

export function ConflictResolutionDialogRoot(): React.JSX.Element {
  const { t } = useTranslation();
  const active = prompts.useActive();
  const shown = prompts.useShown();

  const open = active !== null;
  const deleted = shown?.deleted ?? false;

  const handleOpenChange = (next: boolean): void => {
    if (!next) prompts.dismiss(active);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} size="md">
      <DialogHeader
        title={t(deleted ? "conflictDialog.deleted_title" : "conflictDialog.title", {
          filename: shown?.filename ?? "",
        })}
        description={t(
          deleted ? "conflictDialog.deleted_description" : "conflictDialog.description",
        )}
      />
      <div className="mt-5 flex justify-end gap-2">
        {!deleted && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => resolveActive("reload")}
            autoFocus={false}
          >
            {t("conflictDialog.reload_from_disk")}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => resolveActive("cancel")}>
          {t("action.cancel")}
        </Button>
        <Button variant="default" size="sm" onClick={() => resolveActive("overwrite")} autoFocus>
          {t(deleted ? "conflictDialog.create_again" : "conflictDialog.overwrite")}
        </Button>
      </div>
    </Dialog>
  );
}
