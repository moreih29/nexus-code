import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@/components/ui/icon-button";
import { ipcCallResult } from "@/ipc/client";
import { useBrowserRuntimeStore } from "@/state/stores/browser-runtime";
import { cn } from "@/utils/cn";
import { isImeComposing } from "@/utils/ime";
import { BROWSER_FIND_TEXT_MAX } from "../../../../shared/browser/find";

interface BrowserFindBarProps {
  tabId: string;
  focusToken: number;
  onClose: () => void;
}

export function BrowserFindBar({ tabId, focusToken, onClose }: BrowserFindBarProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const found = useBrowserRuntimeStore((s) => s.runtimes.get(tabId)?.found ?? null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusToken is not read in the body; each new token refocuses the field.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken]);

  useEffect(
    () => () => {
      void ipcCallResult("browser", "find", { tabId, text: "", forward: true, next: false });
      useBrowserRuntimeStore.getState().setRuntime(tabId, { found: null });
    },
    [tabId],
  );

  function search(text: string, forward: boolean, next: boolean) {
    if (text === "") useBrowserRuntimeStore.getState().setRuntime(tabId, { found: null });
    void ipcCallResult("browser", "find", { tabId, text, forward, next });
  }

  const searched = query !== "";
  const none = searched && found !== null && found.matches === 0;
  const count =
    !searched || found === null
      ? ""
      : found.matches === 0
        ? t("previewFind.none")
        : t("previewFind.count", { current: found.active, total: found.matches });
  const canMove = searched && (found?.matches ?? 0) > 0;

  return (
    <search
      data-testid="browser-find-bar"
      className="flex items-center justify-end gap-0.5 border-b border-[var(--surface-island-border)] px-2 py-0.5"
    >
      <input
        ref={inputRef}
        type="text"
        value={query}
        maxLength={BROWSER_FIND_TEXT_MAX}
        spellCheck={false}
        autoComplete="off"
        placeholder={t("previewFind.placeholder")}
        aria-label={t("previewFind.placeholder")}
        onChange={(event) => {
          setQuery(event.target.value);
          search(event.target.value, true, false);
        }}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            if (searched) search(query, !event.shiftKey, true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        className="h-6 w-56 min-w-0 shrink rounded-(--radius-control) border border-[var(--surface-island-border)] bg-transparent px-2 text-app-ui-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
      />
      <span
        aria-live="polite"
        className={cn(
          "min-w-16 shrink-0 px-1 text-right text-app-ui-sm tabular-nums whitespace-nowrap",
          none ? "text-[var(--state-error-fg)]" : "text-muted-foreground",
        )}
      >
        {count}
      </span>
      <IconButton
        label={t("previewFind.previous")}
        disabled={!canMove}
        onClick={() => search(query, false, true)}
      >
        <ChevronUp className="size-4" aria-hidden="true" />
      </IconButton>
      <IconButton
        label={t("previewFind.next")}
        disabled={!canMove}
        onClick={() => search(query, true, true)}
      >
        <ChevronDown className="size-4" aria-hidden="true" />
      </IconButton>
      <IconButton label={t("previewFind.close")} onClick={onClose}>
        <X className="size-4" aria-hidden="true" />
      </IconButton>
    </search>
  );
}
