import fs from "node:fs";
import path from "node:path";
import {
  BROWSER_PLACE_SUGGESTIONS,
  type BrowserPlace,
  type BrowserPlaceCounts,
} from "../../../shared/browser/places";

export interface StoredPlace extends BrowserPlace {
  readonly visits: number;
  readonly lastVisit: number;
}

const URL_MAX = 2000;
const TITLE_MAX = 300;
const DAY_MS = 86_400_000;

export function isKeepablePlaceUrl(url: string): boolean {
  return url.length <= URL_MAX && /^https?:\/\//i.test(url);
}

function hostAndPath(url: string): string {
  return url
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .toLowerCase();
}

function score(place: StoredPlace, tokens: readonly string[], now: number): number {
  const address = hostAndPath(place.url);
  const title = place.title.toLowerCase();
  let total = 0;
  for (const token of tokens) {
    if (address.startsWith(token)) total += 60;
    else if (address.includes(token)) total += 20;
    else if (title.includes(token)) total += 10;
    else return -1;
  }
  if (place.kind === "bookmark") total += 25;
  total += Math.min(30, Math.log2(place.visits + 1) * 5);
  const age = Math.max(0, now - place.lastVisit) / DAY_MS;
  total += place.lastVisit > 0 ? Math.max(0, 15 - age / 4) : 0;
  return total - Math.min(10, address.length / 40);
}

export class BrowserPlaces {
  private places: Map<string, StoredPlace> | null = null;

  constructor(private readonly file: string) {}

  private all(): Map<string, StoredPlace> {
    if (this.places) return this.places;
    const places = new Map<string, StoredPlace>();
    try {
      const stored = JSON.parse(fs.readFileSync(this.file, "utf8")) as { places?: StoredPlace[] };
      for (const place of stored.places ?? []) {
        if (typeof place?.url === "string" && isKeepablePlaceUrl(place.url)) {
          places.set(place.url, {
            url: place.url,
            title: typeof place.title === "string" ? place.title : "",
            kind: place.kind === "bookmark" ? "bookmark" : "visit",
            visits: Number.isFinite(place.visits) ? place.visits : 0,
            lastVisit: Number.isFinite(place.lastVisit) ? place.lastVisit : 0,
          });
        }
      }
    } catch {}
    this.places = places;
    return places;
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const scratch = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(scratch, JSON.stringify({ places: [...this.all().values()] }), {
      mode: 0o600,
    });
    fs.renameSync(scratch, this.file);
  }

  add(found: readonly StoredPlace[]): BrowserPlaceCounts {
    const places = this.all();
    let bookmarks = 0;
    let visits = 0;
    for (const place of found) {
      if (!isKeepablePlaceUrl(place.url)) continue;
      const known = places.get(place.url);
      const kind = known?.kind === "bookmark" ? "bookmark" : place.kind;
      places.set(place.url, {
        url: place.url,
        title: (place.title || known?.title || "").slice(0, TITLE_MAX),
        kind,
        visits: Math.max(known?.visits ?? 0, place.visits),
        lastVisit: Math.max(known?.lastVisit ?? 0, place.lastVisit),
      });
      if (place.kind === "bookmark") bookmarks++;
      else visits++;
    }
    this.save();
    return { bookmarks, visits };
  }

  counts(): BrowserPlaceCounts {
    let bookmarks = 0;
    let visits = 0;
    for (const place of this.all().values()) {
      if (place.kind === "bookmark") bookmarks++;
      else visits++;
    }
    return { bookmarks, visits };
  }

  clear(): void {
    this.places = new Map();
    fs.rmSync(this.file, { force: true });
  }

  search(query: string, now: number = Date.now()): BrowserPlace[] {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];
    const ranked: { place: StoredPlace; score: number }[] = [];
    for (const place of this.all().values()) {
      const points = score(place, tokens, now);
      if (points >= 0) ranked.push({ place, score: points });
    }
    ranked.sort((a, b) => b.score - a.score || a.place.url.length - b.place.url.length);
    return ranked
      .slice(0, BROWSER_PLACE_SUGGESTIONS)
      .map(({ place }) => ({ url: place.url, title: place.title, kind: place.kind }));
  }
}
