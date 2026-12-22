import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DialogHeader } from "@/components/ui/dialog-header";
import { createPromptQueue } from "@/components/ui/prompt-queue";

export type SaveConfirmChoice = "save" | "dont-save" | "cancel";

const prompts = createPromptQueue<{ filename: string }, SaveConfirmChoice>("cancel");
const resolveActive = prompts.answer;

export function showSaveConfirm(filename: string): Promise<SaveConfirmChoice> {
  return prompts.ask({ filename });
}

export function SaveConfirmDialogRoot(): React.JSX.Element {
  const { t } = useTranslation();
  const active = prompts.useActive();
  const shown = prompts.useShown();

  const open = active !== null;

  const handleOpenChange = (next: boolean): void => {
    if (!next) prompts.dismiss(active);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} size="sm">
      <DialogHeader
        title={t("saveConfirm.title", { filename: shown?.filename ?? "" })}
        description={t("saveConfirm.description")}
      />
      <div className="mt-5 flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => resolveActive("dont-save")}
          autoFocus={false}
        >
          {t("saveConfirm.dont_save")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => resolveActive("cancel")}>
          {t("action.cancel")}
        </Button>
        <Button variant="default" size="sm" onClick={() => resolveActive("save")} autoFocus>
          {t("action.save")}
        </Button>
      </div>
    </Dialog>
  );
}
