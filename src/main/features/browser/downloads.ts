import fs from "node:fs";
import path from "node:path";
import { app, type DownloadItem, type Session, type WebContents } from "electron";
import { createLogger } from "../../../shared/log/main";

const logger = createLogger("browser-downloads");

const claimed = new WeakSet<DownloadItem>();
const noticed = new WeakSet<Session>();
const reserved = new Set<string>();

export function freePath(dir: string, file: string, taken: (p: string) => boolean): string {
  const name = path.basename(file) || "download";
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let n = 1; taken(candidate); n++) candidate = path.join(dir, `${stem} (${n})${ext}`);
  return candidate;
}

export function saveIn(item: DownloadItem, dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = freePath(dir, item.getFilename(), (p) => reserved.has(p) || fs.existsSync(p));
  reserved.add(file);
  item.once("done", () => reserved.delete(file));
  item.setSavePath(file);
  return file;
}

let watcher: ((item: DownloadItem, partition: string) => void) | null = null;

export function watchDownloads(watch: (item: DownloadItem, partition: string) => void): void {
  watcher = watch;
}

export function claimDownload(item: DownloadItem): void {
  claimed.add(item);
}

export function downloadsDir(
  pathOf: (name: "downloads" | "home") => string = (name) => app.getPath(name),
): string {
  try {
    return pathOf("downloads");
  } catch {
    return path.join(pathOf("home"), "Downloads");
  }
}

export function noticeDownloads(
  session: Session,
  partition: string,
  notify: (from: WebContents, file: string) => void,
  dir: () => string = downloadsDir,
): void {
  if (noticed.has(session)) return;
  noticed.add(session);
  session.on("will-download", (_event, item, from) => {
    if (!claimed.has(item)) {
      try {
        saveIn(item, dir());
        watcher?.(item, partition);
      } catch (error) {
        logger.warn(`[download] no folder to save in: ${String(error)}`);
      }
    }
    item.once("done", (_done, state) => {
      if (state !== "completed" || claimed.has(item)) return;
      notify(from, path.basename(item.getSavePath()));
    });
  });
}
