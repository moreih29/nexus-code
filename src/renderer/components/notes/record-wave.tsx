import { useEffect, useRef, useState } from "react";
import { useRecorderStore } from "../../services/notes/recorder-state";

export const WAVE_BARS = 16;
const SAMPLE_MS = 120;
const QUIET = Array<number>(WAVE_BARS).fill(0);

export function barHeight(level: number): number {
  return Math.round(3 + Math.min(1, Math.max(0, level)) * 13);
}

export function RecordWave({ live }: { live: boolean }) {
  const [heard, setHeard] = useState(QUIET);
  const peak = useRef(0);
  useEffect(() => {
    if (!live) return;
    const stop = useRecorderStore.subscribe(({ level }) => {
      peak.current = Math.max(peak.current, level);
    });
    const timer = setInterval(() => {
      const next = Math.max(peak.current, useRecorderStore.getState().level);
      peak.current = 0;
      setHeard((last) => [...last.slice(1), next]);
    }, SAMPLE_MS);
    return () => {
      stop();
      clearInterval(timer);
    };
  }, [live]);
  return (
    <span
      aria-hidden="true"
      data-testid="note-record-wave"
      className={`mx-1 flex h-4 shrink-0 items-center gap-[1.5px] ${live ? "text-[var(--state-success-fg)]" : "text-muted-foreground"}`}
    >
      {heard.map((level, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: a bar is its place in the row
          key={i}
          className="w-[2px] rounded-full bg-current"
          style={{ height: barHeight(level), opacity: 0.35 + (0.65 * i) / (WAVE_BARS - 1) }}
        />
      ))}
    </span>
  );
}
