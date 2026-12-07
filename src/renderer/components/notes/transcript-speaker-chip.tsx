import { Check, Eye, Merge, MoreHorizontal, Pencil, Users, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import type { LineTarget } from "./transcript-line";

export function SpeakerChip({
  name,
  named,
  color,
  picked,
  suggestion,
  mergeTargets,
  onPick,
  onRename,
  onAccept,
  onReject,
  onMerge,
}: {
  name: string;
  named: boolean;
  color: string;
  picked: boolean;
  suggestion?: string;
  mergeTargets?: readonly LineTarget[];
  onPick: () => void;
  onRename?: () => void;
  onAccept?: () => void;
  onReject?: () => void;
  onMerge?: (to: string) => void;
}) {
  const { t } = useTranslation("notes");
  const ViewIcon = picked ? Users : Eye;
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center rounded-(--radius-pill) border text-app-micro",
        picked
          ? "border-ring bg-[var(--sidebar-item-selected-bg)] text-foreground"
          : named
            ? "border-border text-foreground"
            : "border-dashed border-border text-muted-foreground",
      )}
    >
      <button
        type="button"
        aria-pressed={picked}
        className="inline-flex h-full items-center gap-1.5 rounded-(--radius-pill) pr-1 pl-2 hover:bg-[var(--state-hover-bg)]"
        onClick={onPick}
        title={picked ? t("transcript.everyone") : t("transcript.only")}
        data-testid="speaker-chip"
      >
        <span className="size-1.5 rounded-full" style={{ background: color }} aria-hidden="true" />
        {name}
        {suggestion && (
          <span className="text-muted-foreground">
            · {t("voiceMemory.suggestion", { name: suggestion })}
          </span>
        )}
      </button>
      {suggestion && (
        <>
          <button
            type="button"
            className="inline-flex size-5 items-center justify-center rounded-(--radius-pill) text-[var(--state-success-fg)] hover:bg-[var(--state-hover-bg)]"
            aria-label={t("voiceMemory.accept", { name: suggestion })}
            title={t("voiceMemory.accept", { name: suggestion })}
            onClick={onAccept}
          >
            <Check className="size-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="inline-flex size-5 items-center justify-center rounded-(--radius-pill) text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground"
            aria-label={t("voiceMemory.reject", { name: suggestion })}
            title={t("voiceMemory.reject", { name: suggestion })}
            onClick={onReject}
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </>
      )}
      {picked && onRename && (
        <button
          type="button"
          className="mr-0.5 inline-flex size-5 items-center justify-center rounded-(--radius-pill) text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground"
          onClick={onRename}
          aria-label={t("transcript.rename")}
          title={t("transcript.rename")}
          data-testid="speaker-chip-rename"
        >
          <Pencil className="size-3" aria-hidden="true" />
        </button>
      )}
      <DropdownMenuRoot>
        <DropdownMenuTrigger>
          <button
            type="button"
            className="mr-0.5 inline-flex size-5 items-center justify-center rounded-(--radius-pill) text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground"
            aria-label={t("transcript.speakerOptions", { name })}
            title={t("transcript.speakerOptions", { name })}
          >
            <MoreHorizontal className="size-3" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {onRename && (
            <DropdownMenuItem onSelect={onRename}>
              <span className="flex items-center gap-2">
                <Pencil className="size-3.5" aria-hidden="true" />
                {t("transcript.rename")}
              </span>
            </DropdownMenuItem>
          )}
          {onMerge && mergeTargets && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={!mergeTargets.length}>
                <span className="flex items-center gap-2">
                  <Merge className="size-3.5" aria-hidden="true" />
                  {t("transcript.mergeSpeaker")}
                </span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {mergeTargets.map((target) => (
                  <DropdownMenuItem key={target.key} onSelect={() => onMerge(target.key)}>
                    <span className="flex items-center gap-2">
                      <span
                        className="size-1.5 rounded-full"
                        style={{ background: target.color }}
                        aria-hidden="true"
                      />
                      {target.name}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuItem onSelect={onPick}>
            <span className="flex items-center gap-2">
              <ViewIcon className="size-3.5" aria-hidden="true" />
              {picked ? t("transcript.everyone") : t("transcript.only")}
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </span>
  );
}

export function PickedSpeaker({
  name,
  color,
  onClear,
}: {
  name: string;
  color: string | null;
  onClear: () => void;
}) {
  const { t } = useTranslation("notes");
  return (
    <button
      type="button"
      className="inline-flex h-6 min-w-0 items-center gap-1.5 rounded-(--radius-pill) border border-ring bg-[var(--sidebar-item-selected-bg)] pr-1 pl-2 text-app-micro text-foreground hover:bg-[var(--state-hover-bg)]"
      onClick={onClear}
      title={t("transcript.everyone")}
      data-testid="transcript-picked"
    >
      {color && (
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ background: color }}
          aria-hidden="true"
        />
      )}
      <span className="truncate">{name}</span>
      <span className="sr-only">{t("transcript.everyone")}</span>
      <X className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}
