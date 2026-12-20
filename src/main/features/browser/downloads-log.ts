import path from "node:path";
import type { DownloadItem } from "electron";
import { BROWSER_DOWNLOADS_MAX, type BrowserDownload } from "../../../shared/browser/downloads";

type Item = Pick<
  DownloadItem,
  "getSavePath" | "getReceivedBytes" | "getTotalBytes" | "isPaused" | "cancel" | "on" | "once"
>;

interface Entry {
  id: string;
  path: string;
  item: Item | null;
  download: BrowserDownload;
}

export const DOWNLOAD_PROGRESS_EVERY_MS = 300;

export class DownloadLog {
  private entries: Entry[] = [];
  private next = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly changed: (downloads: BrowserDownload[]) => void,
    private readonly max = BROWSER_DOWNLOADS_MAX,
  ) {}

  list(): BrowserDownload[] {
    return this.entries.map((entry) => entry.download);
  }

  pathOf(id: string): string | null {
    return this.entries.find((entry) => entry.id === id)?.path ?? null;
  }

  add(item: Item, partition: string): void {
    const file = item.getSavePath();
    const entry: Entry = {
      id: `download-${++this.next}`,
      path: file,
      item,
      download: {
        id: `download-${this.next}`,
        partition,
        file: path.basename(file),
        received: item.getReceivedBytes(),
        total: item.getTotalBytes(),
        state: "progressing",
      },
    };
    this.entries = [entry, ...this.entries].slice(0, this.max);
    item.on("updated", (_event, state) => {
      entry.download = {
        ...entry.download,
        received: item.getReceivedBytes(),
        total: item.getTotalBytes(),
        state: state === "interrupted" ? "interrupted" : item.isPaused() ? "paused" : "progressing",
      };
      this.later();
    });
    item.once("done", (_event, state) => {
      entry.item = null;
      entry.download = {
        ...entry.download,
        received: item.getReceivedBytes(),
        total: item.getTotalBytes(),
        state,
      };
      this.now();
    });
    this.now();
  }

  cancel(id: string): void {
    this.entries.find((entry) => entry.id === id)?.item?.cancel();
  }

  clear(partition: string): void {
    this.entries = this.entries.filter(
      (entry) => entry.item !== null || entry.download.partition !== partition,
    );
    this.now();
  }

  private later(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => this.now(), DOWNLOAD_PROGRESS_EVERY_MS);
  }

  private now(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.changed(this.list());
  }
}
