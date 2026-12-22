import type { IpcResult } from "../../../shared/ipc/result";

export const UNANSWERED_KEEP_MS = 5 * 60_000;

const unanswered = new Map<string, { key: string; at: number }>();

export async function askOnce<T>(
  what: readonly string[],
  ask: (key: string) => Promise<IpcResult<T>>,
): Promise<IpcResult<T>> {
  const name = JSON.stringify(what);
  const known = unanswered.get(name);
  unanswered.delete(name);
  const key = known && Date.now() - known.at < UNANSWERED_KEEP_MS ? known.key : crypto.randomUUID();
  const result = await ask(key);
  if (!result.ok && result.kind === "unavailable") unanswered.set(name, { key, at: Date.now() });
  return result;
}
