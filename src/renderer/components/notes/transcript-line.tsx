import { Bookmark, ListTodo, Play, Plus } from "lucide-react";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import type { TranscriptLine } from "../../../shared/notes/transcript";
import { clockOf, type SpeakerMoveScope } from "../../../shared/notes/transcript-edits";
import { FIND_COLORS } from "../../services/editor/preview/find/dom-finder";
import {
  DropdownMenuAtPoint,
  DropdownMenuItem,
  type DropdownMenuPoint,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../ui/dropdown-menu";
import { type InkTrail, LineInk, PartialInk } from "./transcript-ink";

function Marked({ text, marks }: { text: string; marks: readonly number[] }) {
  if (marks.length === 0) return text;
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (let i = 0; i + 1 < marks.length; i += 2) {
    const start = marks[i] as number;
    const end = marks[i + 1] as number;
    if (start > at) parts.push(text.slice(at, start));
    parts.push(
      <mark
        key={start}
        className="rounded-[2px] text-inherit"
        style={{ backgroundColor: FIND_COLORS.match }}
      >
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

export const LineRow = memo(function LineRow({
  rowKey,
  onPlay,
  marked,
  recordingId,
  line,
  name,
  suggested = false,
  undecided = false,
  color,
  marks,
  narrowed,
  lit,
  summaryTask = false,
  trail,
  newest = false,
  onSpeaker,
  onQuote,
  onTask,
  onDragTask,
  onShowTask,
  onShowInWhole,
}: {
  rowKey: string;
  onPlay?: () => void;
  marked?: boolean;
  recordingId: string;
  line: TranscriptLine;
  name: string;
  suggested?: boolean;
  undecided?: boolean;
  color: string;
  marks: readonly number[];
  narrowed: boolean;
  lit: boolean;
  summaryTask?: boolean;
  trail?: InkTrail;
  newest?: boolean;
  onSpeaker?: (recordingId: string, line: TranscriptLine, point: DropdownMenuPoint) => void;
  onQuote?: (recordingId: string, line: TranscriptLine) => void;
  onTask?: (recordingId: string, line: TranscriptLine) => void;
  onDragTask?: (recordingId: string, line: TranscriptLine, data: DataTransfer) => void;
  onShowTask?: (recordingId: string, line: TranscriptLine) => void;
  onShowInWhole: (rowKey: string) => void;
}) {
  const { t } = useTranslation("notes");
  const time = clockOf(line.startMs);
  const quiet = suggested || undecided;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drag source only; the to-do button does the same by keyboard
    <div
      className={cn(
        "group relative rounded-(--radius-control) text-app-ui-sm leading-5 text-foreground transition-colors duration-500",
        lit && "bg-[var(--sidebar-item-selected-bg)]",
        onDragTask && "cursor-grab active:cursor-grabbing",
      )}
      draggable={onDragTask ? true : undefined}
      onDragStart={onDragTask ? (e) => onDragTask(recordingId, line, e.dataTransfer) : undefined}
      data-testid="transcript-line"
      data-lit={lit || undefined}
    >
      {marked && (
        <Bookmark className="mr-1 inline size-3 fill-current text-[var(--state-warning-fg)]" />
      )}
      {onPlay && (
        <button
          type="button"
          onClick={onPlay}
          title={t("meeting.play")}
          aria-label={`${t("meeting.play")} ${time}`}
          className="mr-1 inline-flex size-5 items-center justify-center rounded text-[var(--state-info-fg)] hover:bg-[var(--state-hover-bg)]"
        >
          <Play className="size-3" />
        </button>
      )}
      {narrowed ? (
        <button
          type="button"
          className="mr-1.5 rounded-(--radius-control) text-app-micro text-muted-foreground tabular-nums hover:text-foreground hover:underline"
          onClick={() => onShowInWhole(rowKey)}
          title={t("transcript.inContext")}
          data-testid="transcript-line-time"
        >
          {time}
        </button>
      ) : (
        <span className="mr-1.5 text-app-micro text-muted-foreground tabular-nums">{time}</span>
      )}
      {summaryTask &&
        (onShowTask ? (
          <button
            type="button"
            className="mr-1.5 inline-flex items-center whitespace-nowrap rounded-(--radius-control) border border-[var(--state-info-border)] bg-[var(--state-info-bg)] px-1 text-app-micro text-[var(--state-info-fg)] hover:underline"
            title={t("transcript.showTask")}
            onClick={() => onShowTask(recordingId, line)}
            data-testid="transcript-line-task-badge"
          >
            {t("summary.task")}
          </button>
        ) : (
          <span className="mr-1.5 inline-flex items-center whitespace-nowrap rounded-(--radius-control) border border-[var(--state-info-border)] bg-[var(--state-info-bg)] px-1 text-app-micro text-[var(--state-info-fg)]">
            {t("summary.task")}
          </span>
        ))}
      {onSpeaker ? (
        <button
          type="button"
          aria-haspopup="menu"
          className={cn(
            "mr-1.5 rounded-(--radius-control) font-medium hover:bg-[var(--state-hover-bg)]",
            quiet && "text-muted-foreground",
            undecided && "italic",
          )}
          style={quiet ? undefined : { color }}
          title={t("transcript.moveLine")}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            onSpeaker(recordingId, line, { x: box.left, y: box.bottom + 4 });
          }}
          data-testid="transcript-line-speaker"
          data-undecided={undecided || undefined}
        >
          {name}
        </button>
      ) : (
        <span
          className={cn(
            "mr-1.5 font-medium",
            quiet && "text-muted-foreground",
            undecided && "italic",
          )}
          style={quiet ? undefined : { color }}
          data-testid="transcript-line-speaker"
          data-undecided={undecided || undefined}
        >
          {name}
        </span>
      )}
      {trail && marks.length === 0 ? (
        <LineInk text={line.text} newest={newest} trail={trail} />
      ) : (
        <Marked text={line.text} marks={marks} />
      )}
      {onTask && (
        <button
          type="button"
          className={cn(
            "absolute top-0 hidden size-5 items-center justify-center rounded-(--radius-control) border border-border bg-popover text-muted-foreground group-hover:inline-flex hover:text-foreground",
            onQuote ? "right-6" : "right-0",
          )}
          onClick={() => onTask(recordingId, line)}
          aria-label={t("transcript.addTask")}
          title={t("transcript.addTask")}
          data-testid="transcript-line-task"
        >
          <ListTodo className="size-3" />
        </button>
      )}
      {onQuote && (
        <button
          type="button"
          className="absolute top-0 right-0 hidden size-5 items-center justify-center rounded-(--radius-control) border border-border bg-popover text-muted-foreground group-hover:inline-flex hover:text-foreground"
          onClick={() => onQuote(recordingId, line)}
          aria-label={t("transcript.insert")}
          title={t("transcript.insert")}
        >
          <Plus className="size-3" />
        </button>
      )}
    </div>
  );
});

export function PartialRow({
  name,
  suggested = false,
  undecided = false,
  color,
  text,
  marks,
  trail,
}: {
  name: string;
  suggested?: boolean;
  undecided?: boolean;
  color: string;
  text: string;
  marks: readonly number[];
  trail: InkTrail;
}) {
  return (
    <div className="text-app-ui-sm leading-5 text-foreground">
      <span
        className={cn(
          "mr-1.5 font-medium",
          (suggested || undecided) && "text-muted-foreground",
          undecided && "italic",
        )}
        style={suggested || undecided ? undefined : { color }}
        data-undecided={undecided || undefined}
      >
        {name}
      </span>
      {marks.length === 0 ? (
        <PartialInk text={text} trail={trail} />
      ) : (
        <span className="text-muted-foreground">
          <Marked text={text} marks={marks} />
        </span>
      )}
    </div>
  );
}

export interface LineTarget {
  readonly key: string;
  readonly name: string;
  readonly color: string;
}

export const LineMoveMenu = memo(function LineMoveMenu({
  point,
  targets,
  onMove,
  onClose,
}: {
  point: DropdownMenuPoint | null;
  targets: readonly LineTarget[];
  onMove: (to: string | null, scope: SpeakerMoveScope) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("notes");
  const scopes = [
    ["line", t("transcript.moveScope.line")],
    ["following", t("transcript.moveScope.following")],
    ["all", t("transcript.moveScope.all")],
  ] as const;
  const choices = [...targets, { key: null, name: t("transcript.newSpeaker"), color: null }];
  return (
    <DropdownMenuAtPoint point={point} onClose={onClose}>
      {choices.map(({ key, name, color }) => (
        <DropdownMenuSub key={key ?? "new"}>
          <DropdownMenuSubTrigger>
            <span className="flex items-center gap-2">
              {color ? (
                <span
                  className="size-1.5 rounded-full"
                  style={{ background: color }}
                  aria-hidden="true"
                />
              ) : (
                <Plus className="size-3.5" aria-hidden="true" />
              )}
              {name}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {scopes.map(([scope, label]) => (
              <DropdownMenuItem key={scope} onSelect={() => onMove(key, scope)}>
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ))}
    </DropdownMenuAtPoint>
  );
});
