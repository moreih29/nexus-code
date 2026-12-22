import { cutText } from "../../../../shared/util/cut-text";

export const TEXT_LIMITS = [64 * 1024, 8 * 1024, 1024];

export function withShortTexts<T>(value: T, most: number): T {
  if (typeof value === "string") {
    if (value.length <= most) return value;
    const start = cutText(value, most);
    return `${start} … (+${value.length - start.length})` as T;
  }
  if (Array.isArray(value)) return value.map((item) => withShortTexts(item, most)) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, withShortTexts(item, most)]),
  ) as T;
}

export function fitTexts<T>(value: T, fits: (shorter: T) => boolean): T | null {
  for (const most of TEXT_LIMITS) {
    const shorter = withShortTexts(value, most);
    if (fits(shorter)) return shorter;
  }
  return null;
}
