import { ScrollText } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

export const NOTE_ACTION_CLASS =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-(--radius-control) border border-border px-2.5 text-app-ui-sm text-foreground hover:bg-[var(--state-hover-bg)]";

export function NoteHeaderFrame({
  title,
  caption,
  onShowTranscript,
  children,
}: {
  title: ReactNode;
  caption: ReactNode;
  onShowTranscript?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("notes");
  return (
    <div className="flex shrink-0 flex-wrap items-start gap-2 border-b border-border px-6 pt-3 pb-2.5">
      <div className="flex min-w-48 flex-1 flex-col gap-0.5">
        {title}
        <span className="flex min-w-0 items-center text-app-micro text-muted-foreground">
          {caption}
        </span>
      </div>
      <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
        {onShowTranscript && (
          <button
            type="button"
            className={NOTE_ACTION_CLASS}
            onClick={onShowTranscript}
            data-testid="note-show-transcript"
          >
            <ScrollText className="size-3.5" aria-hidden="true" />
            {t("transcript.show")}
          </button>
        )}
        {children}
      </div>
    </div>
  );
}
