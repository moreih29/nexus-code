import { z } from "zod";

export const BROWSER_DOWNLOADS_MAX = 50;

export const BrowserDownloadSchema = z.object({
  id: z.string(),
  partition: z.string(),
  file: z.string(),
  received: z.number(),
  total: z.number(),
  state: z.enum(["progressing", "paused", "completed", "cancelled", "interrupted"]),
});
export type BrowserDownload = z.infer<typeof BrowserDownloadSchema>;

export function downloadPercent(
  download: Pick<BrowserDownload, "received" | "total">,
): number | null {
  if (download.total <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((download.received / download.total) * 100)));
}
