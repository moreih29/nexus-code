import path from "node:path";
import { BrowserPlaces } from "./places";

export function placesFile(dir: string, profile: string | undefined): string {
  return path.join(dir, profile ? `browser-places-${profile}.json` : "browser-places.json");
}

export class PlacesBook {
  private readonly open = new Map<string, BrowserPlaces>();

  constructor(private readonly dir: string) {}

  of(profile: string | undefined): BrowserPlaces {
    const key = profile ?? "";
    const known = this.open.get(key);
    if (known) return known;
    const places = new BrowserPlaces(placesFile(this.dir, profile));
    this.open.set(key, places);
    return places;
  }

  flush(): void {
    for (const places of this.open.values()) places.flush();
  }

  forget(profile: string): void {
    this.of(profile).clear();
    this.open.delete(profile);
  }
}
