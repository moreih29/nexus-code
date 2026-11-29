import type { TFunction } from "i18next";
import { cn } from "@/utils/cn";
import type {
  TerminalProgress,
  TerminalProgressState,
} from "../../../services/terminal/osc-progress";

const RADIUS = 4.75;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const INDETERMINATE_ARC = 0.3;

const COLOR: Record<TerminalProgressState, string> = {
  normal: "var(--state-selected-indicator)",
  indeterminate: "var(--state-selected-indicator)",
  error: "var(--destructive)",
  paused: "var(--state-warning-fg)",
};

export function progressLabel(t: TFunction, progress: TerminalProgress): string {
  if (progress.state === "indeterminate") return t("terminal.progress.busy");
  if (progress.state === "normal")
    return t("terminal.progress.normal", { percent: progress.percent ?? 0 });
  const word = t(
    progress.state === "error" ? "terminal.progress.error" : "terminal.progress.paused",
  );
  return progress.percent === null ? word : `${word} · ${progress.percent}%`;
}

export function ProgressRing({ progress, label }: { progress: TerminalProgress; label: string }) {
  const indeterminate = progress.state === "indeterminate";
  const fraction = indeterminate ? INDETERMINATE_ARC : (progress.percent ?? 100) / 100;
  return (
    <svg
      role="img"
      aria-label={label}
      width={12}
      height={12}
      viewBox="0 0 12 12"
      className={cn("shrink-0", indeterminate && "animate-spin motion-reduce:animate-none")}
      style={{ color: COLOR[progress.state] }}
      data-testid="terminal-progress-ring"
      data-state={progress.state}
    >
      <title>{label}</title>
      <circle
        cx={6}
        cy={6}
        r={RADIUS}
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.25}
        strokeWidth={1.75}
      />
      <circle
        cx={6}
        cy={6}
        r={RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeDasharray={`${fraction * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
        transform="rotate(-90 6 6)"
      />
    </svg>
  );
}

export function TerminalProgressEdge({ progress }: { progress: TerminalProgress }) {
  const indeterminate = progress.state === "indeterminate";
  const width = indeterminate || progress.percent === null ? 100 : progress.percent;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 h-0.5"
      data-testid="terminal-progress-edge"
    >
      <div
        className={cn(
          "h-full transition-[width] duration-300",
          indeterminate && "animate-pulse motion-reduce:animate-none",
        )}
        style={{ width: `${width}%`, backgroundColor: COLOR[progress.state] }}
      />
    </div>
  );
}
