export type TerminalProgressState = "normal" | "error" | "indeterminate" | "paused";

export interface TerminalProgress {
  state: TerminalProgressState;
  percent: number | null;
}

const STATES: Record<string, TerminalProgressState> = {
  "1": "normal",
  "2": "error",
  "3": "indeterminate",
  "4": "paused",
};

export function progressOf(
  data: string,
  previous: TerminalProgress | null,
): TerminalProgress | null | undefined {
  if (!data.startsWith("4;") && data !== "4") return undefined;
  const [, code = "0", value = ""] = data.split(";");
  if (code === "0" || code === "") return null;
  const state = STATES[code];
  if (!state) return undefined;
  if (state === "indeterminate") return { state, percent: null };
  const parsed = /^\d+$/.test(value) ? Math.min(100, Number(value)) : null;
  if (state === "normal") return { state, percent: parsed ?? 0 };
  return { state, percent: parsed ?? previous?.percent ?? null };
}
