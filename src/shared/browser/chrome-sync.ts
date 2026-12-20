import { z } from "zod";
import { ChromeProfileIdSchema } from "./places";

export const CHROME_SYNC_DEFAULT = "default";

export const ChromeSyncSchema = z.record(z.string().max(8), ChromeProfileIdSchema);
export type ChromeSync = z.infer<typeof ChromeSyncSchema>;

export function chromeSyncKey(profile: string | null | undefined): string {
  return profile || CHROME_SYNC_DEFAULT;
}

export function chromeSyncProfile(key: string): string | undefined {
  return key === CHROME_SYNC_DEFAULT ? undefined : key;
}
