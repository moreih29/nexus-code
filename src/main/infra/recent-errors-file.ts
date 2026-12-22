import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { BugReportRecentErrorSchema } from "../../../packages/remote-protocol/src";
import type { RecentError, RecentErrors } from "./recent-errors";

export const SAVE_DELAY_MS = 1_000;

const SavedSchema = z.object({
  version: z.string(),
  errors: z.array(
    BugReportRecentErrorSchema.omit({ ago: true }).extend({
      at: z.number().int().nonnegative(),
      count: z.number().int().positive(),
    }),
  ),
});

function readSaved(file: string, version: string): RecentError[] {
  try {
    const saved = SavedSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    return saved.success && saved.data.version === version ? saved.data.errors : [];
  } catch {
    return [];
  }
}

export function keepRecentErrors(
  errors: Pick<RecentErrors, "restore" | "entriesNow" | "onChange">,
  file: string,
  version: string,
  warn: (message: string) => void,
): { flush(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let warned = false;
  const flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    try {
      const draft = `${file}.new`;
      writeFileSync(draft, JSON.stringify({ version, errors: errors.entriesNow() }), {
        mode: 0o600,
      });
      renameSync(draft, file);
    } catch (error) {
      if (!warned) warn(`recent errors not saved: ${(error as NodeJS.ErrnoException).code}`);
      warned = true;
    }
  };
  errors.restore(readSaved(file, version));
  if (errors.entriesNow().length === 0) rmSync(file, { force: true });
  errors.onChange(() => {
    if (timer !== undefined) return;
    timer = setTimeout(flush, SAVE_DELAY_MS);
    timer.unref?.();
  });
  return { flush };
}
