import type { ChatPanel } from "../../../../../packages/remote-protocol/src";
import { MAX_MESSAGE_BYTES } from "../room";
import { ENVELOPE_BYTES } from "./common";

export const MAX_PANEL_BYTES = Math.floor(MAX_MESSAGE_BYTES / 2);

const MAX_WHOLE_PANEL_BYTES = MAX_MESSAGE_BYTES - 2 * ENVELOPE_BYTES;

function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

type Cuttable = Pick<ChatPanel, "tasks" | "agents" | "changedFiles">;

function withoutOlderHalf<T extends { status: string }>(work: readonly T[]): T[] {
  const finished = work.filter((item) => item.status !== "running");
  if (finished.length === 0) return work.slice(Math.ceil(work.length / 2));
  const dropped = new Set(finished.slice(0, Math.ceil(finished.length / 2)));
  return work.filter((item) => !dropped.has(item));
}

function withoutHalfOf(panel: Partial<Cuttable>, key: keyof Cuttable): Partial<Cuttable> {
  if (key === "tasks") return { tasks: withoutOlderHalf(panel.tasks ?? []) };
  if (key === "agents") return { agents: withoutOlderHalf(panel.agents ?? []) };
  const files = panel.changedFiles ?? [];
  return { changedFiles: files.slice(0, Math.floor(files.length / 2)) };
}

const CUTTABLE = ["tasks", "agents", "changedFiles"] as const;

export function fitPanel<P extends Partial<ChatPanel>>(
  panel: P,
  maxBytes = MAX_WHOLE_PANEL_BYTES,
): P {
  let fitted = panel;
  while (bytesOf(fitted) > maxBytes) {
    const [largest] = CUTTABLE.filter((key) => fitted[key]?.length).sort(
      (a, b) => bytesOf(fitted[b]) - bytesOf(fitted[a]),
    );
    if (!largest) return fitted;
    fitted = { ...fitted, ...withoutHalfOf(fitted, largest) };
  }
  return fitted;
}
