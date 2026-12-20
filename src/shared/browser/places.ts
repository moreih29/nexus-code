import { z } from "zod";

export const BROWSER_PLACE_QUERY_MAX = 200;
export const BROWSER_PLACE_SUGGESTIONS = 8;

export const BrowserPlaceSchema = z.object({
  url: z.string(),
  title: z.string(),
  kind: z.enum(["bookmark", "visit"]),
});
export type BrowserPlace = z.infer<typeof BrowserPlaceSchema>;

export const BrowserPlaceCountsSchema = z.object({
  bookmarks: z.number().int().nonnegative(),
  visits: z.number().int().nonnegative(),
});
export type BrowserPlaceCounts = z.infer<typeof BrowserPlaceCountsSchema>;

export const ChromeProfileSchema = z.object({ id: z.string(), name: z.string() });
export type ChromeProfile = z.infer<typeof ChromeProfileSchema>;

export const ChromeProfileIdSchema = z.string().regex(/^(Default|Profile \d{1,4})$/);
