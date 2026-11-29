import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DialogHeader } from "@/components/ui/dialog-header";
import { createPromptQueue } from "@/components/ui/prompt-queue";

export type ConflictResolutionChoice = "overwrite" | "reload" | "cancel";

const prompts = createPromptQueue<{ filename: string }, ConflictResolutionChoice>("cancel");
const resolveActive = prompts.answer;

export function showConflictResolution(filename: string): Promise<ConflictResolutionChoice> {
  return prompts.ask({ filename });
}

export function ConflictResolutionDialogRoot(): React.JSX.Element {
  const { t } = useTranslation();
  const active = prompts.useActive();

  const open = active !== null;

  const handleOpenChange = (next: boolean): void => {
    if (!next) prompts.dismiss(active);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} size="md">
      <DialogHeader
        title={t("conflictDialog.title", { filename: active?.filename ?? "" })}
        description={t("conflictDialog.description")}
      />
      <div className="mt-5 flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => resolveActive("reload")}
          autoFocus={false}
        >
          {t("conflictDialog.reload_from_disk")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => resolveActive("cancel")}>
          {t("action.cancel")}
        </Button>
        <Button variant="default" size="sm" onClick={() => resolveActive("overwrite")} autoFocus>
          {t("conflictDialog.overwrite")}
        </Button>
      </div>
    </Dialog>
  );
}
