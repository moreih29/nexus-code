import { z } from "zod";

export const BROWSER_PLACE_QUERY_MAX = 200;
export const BROWSER_PLACE_SUGGESTIONS = 8;

export const BrowserPlaceSchema = z.object({
  url: z.string(),
  title: z.string(),
  kind: z.enum(["bookmark", "visit"]),
});
export type BrowserPlace = z.infer<typeof BrowserPlaceSchema>;

export const BROWSER_HISTORY_MAX = 300;

export const BrowserVisitSchema = z.object({
  url: z.string(),
  title: z.string(),
  visitedAt: z.number(),
});
export type BrowserVisit = z.infer<typeof BrowserVisitSchema>;

export const BrowserPlaceCountsSchema = z.object({
  bookmarks: z.number().int().nonnegative(),
  visits: z.number().int().nonnegative(),
});
export type BrowserPlaceCounts = z.infer<typeof BrowserPlaceCountsSchema>;

export const ChromeProfileSchema = z.object({ id: z.string(), name: z.string() });
export type ChromeProfile = z.infer<typeof ChromeProfileSchema>;

export const ChromeProfileIdSchema = z.string().regex(/^(Default|Profile \d{1,4})$/);

export interface BrowserBookmark {
  id: string;
  title: string;
  url?: string;
  icon?: string;
  children?: BrowserBookmark[];
}

export const BrowserBookmarkSchema: z.ZodType<BrowserBookmark> = z.lazy(() =>
  z.object({
    id: z.string(),
    title: z.string(),
    url: z.string().optional(),
    icon: z.string().optional(),
    children: z.array(BrowserBookmarkSchema).optional(),
  }),
);

export const BROWSER_BOOKMARK_URL_MAX = 2000;
export const BROWSER_BOOKMARK_TITLE_MAX = 300;
export const BROWSER_BOOKMARK_ICON_MAX = 24_000;

export function isBookmarkIcon(icon: unknown): icon is string {
  if (typeof icon !== "string" || icon.length > BROWSER_BOOKMARK_ICON_MAX) return false;
  if (icon.startsWith("data:image/png;base64,")) return true;
  return icon.length <= BROWSER_BOOKMARK_URL_MAX && /^https?:\/\//i.test(icon);
}

export const ChromeSignInsSchema = z.object({
  cookies: z.number().int().nonnegative(),
  sites: z.number().int().nonnegative(),
});
export type ChromeSignIns = z.infer<typeof ChromeSignInsSchema>;

export function bookmarkedUrls(tree: readonly BrowserBookmark[]): Set<string> {
  const urls = new Set<string>();
  const walk = (nodes: readonly BrowserBookmark[]) => {
    for (const node of nodes) {
      if (node.url !== undefined) urls.add(node.url);
      if (node.children) walk(node.children);
    }
  };
  walk(tree);
  return urls;
}
