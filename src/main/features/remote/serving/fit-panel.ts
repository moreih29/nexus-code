import type { ChatPanel } from "../../../../../packages/remote-protocol/src";
import { MAX_MESSAGE_BYTES } from "../room";
import { ENVELOPE_BYTES } from "./common";

export const MAX_PANEL_BYTES = Math.floor(MAX_MESSAGE_BYTES / 2);

const MAX_WHOLE_PANEL_BYTES = MAX_MESSAGE_BYTES - 2 * ENVELOPE_BYTES;

function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function withoutOlderHalf(tasks: ChatPanel["tasks"]): ChatPanel["tasks"] {
  const finished = tasks.filter((task) => task.status !== "running");
  if (finished.length === 0) return tasks.slice(Math.ceil(tasks.length / 2));
  const dropped = new Set(finished.slice(0, Math.ceil(finished.length / 2)));
  return tasks.filter((task) => !dropped.has(task));
}

export function fitPanel(panel: ChatPanel, maxBytes = MAX_WHOLE_PANEL_BYTES): ChatPanel {
  let fitted = panel;
  while (bytesOf(fitted) > maxBytes) {
    const { tasks, changedFiles } = fitted;
    if (tasks.length === 0 && changedFiles.length === 0) return fitted;
    fitted =
      bytesOf(tasks) >= bytesOf(changedFiles)
        ? { ...fitted, tasks: withoutOlderHalf(tasks) }
        : { ...fitted, changedFiles: changedFiles.slice(0, Math.floor(changedFiles.length / 2)) };
  }
  return fitted;
}
