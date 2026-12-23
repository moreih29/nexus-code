import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DialogHeader } from "@/components/ui/dialog-header";
import { createPromptQueue, useResidualKeyboardClick } from "@/components/ui/prompt-queue";

export interface ConfirmDialogRequest {
  title: string;
  description: string;
  hint?: string;
  details?: readonly string[];
  cancelLabel?: string;
  confirmLabel?: string;
  variant?: "default" | "destructive";
  focus?: "cancel" | "confirm";
  signal?: AbortSignal;
}

const prompts = createPromptQueue<ConfirmDialogRequest, boolean>(false);
const resolveActive = prompts.answer;

export function showConfirmDialog(request: ConfirmDialogRequest): Promise<boolean> {
  return prompts.ask(request, request.signal);
}

export function startsOnCancel({
  variant,
  focus,
}: Pick<ConfirmDialogRequest, "variant" | "focus">): boolean {
  return (focus ?? (variant === "destructive" ? "cancel" : "confirm")) === "cancel";
}

export const CONFIRM_TEXT_CLASS = "break-keep wrap-break-word";

export function ConfirmDialogRoot(): React.JSX.Element {
  const { t } = useTranslation();
  const active = prompts.useActive();
  const shown = prompts.useShown();
  const isResidualKeyboardClick = useResidualKeyboardClick(active);

  const open = active !== null;
  const cancelLabel = shown?.cancelLabel ?? t("action.cancel");
  const confirmLabel = shown?.confirmLabel ?? t("action.confirm");
  const variant = shown?.variant ?? "default";
  const focusCancel = startsOnCancel({ variant, focus: shown?.focus });

  const handleOpenChange = (next: boolean): void => {
    if (!next) prompts.dismiss(active);
  };

  const handleCancelClick = (e: React.MouseEvent): void => {
    if (isResidualKeyboardClick(e)) {
      e.preventDefault();
      return;
    }
    resolveActive(false);
  };

  const handleConfirmClick = (e: React.MouseEvent): void => {
    if (isResidualKeyboardClick(e)) {
      e.preventDefault();
      return;
    }
    resolveActive(true);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      size="sm"
      {...(shown?.description ? {} : { "aria-describedby": undefined })}
    >
      <DialogHeader
        title={shown?.title}
        description={shown?.description}
        descriptionClassName={CONFIRM_TEXT_CLASS}
      />
      {shown?.details && shown.details.length > 0 && (
        <ul className="mt-3 max-h-40 overflow-y-auto rounded-(--radius-control) border border-border px-2 py-1 font-mono text-app-ui-sm text-muted-foreground">
          {shown.details.map((line) => (
            <li key={line} className="truncate" title={line}>
              {line}
            </li>
          ))}
        </ul>
      )}
      {shown?.hint && (
        <p className={`mt-3 ${CONFIRM_TEXT_CLASS} text-app-ui-sm text-muted-foreground`}>
          {shown.hint}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={handleCancelClick} autoFocus={focusCancel}>
          {cancelLabel}
        </Button>
        <Button variant={variant} size="sm" onClick={handleConfirmClick} autoFocus={!focusCancel}>
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
