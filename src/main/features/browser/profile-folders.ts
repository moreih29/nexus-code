import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { BrowserProfileIdSchema } from "../../../shared/browser/profiles";

const REMOVED_FILE = "browser-profiles-removed.json";
const RemovedSchema = z.array(BrowserProfileIdSchema);

function readRemoved(userData: string): string[] {
  try {
    return RemovedSchema.parse(
      JSON.parse(fs.readFileSync(path.join(userData, REMOVED_FILE), "utf8")),
    );
  } catch {
    return [];
  }
}

export function noteRemovedProfile(userData: string, id: string): void {
  const removed = readRemoved(userData);
  if (removed.includes(id)) return;
  try {
    fs.writeFileSync(path.join(userData, REMOVED_FILE), JSON.stringify([...removed, id]));
  } catch {}
}

export function removeProfileFolders(userData: string, known: readonly string[]): void {
  const removed = readRemoved(userData);
  if (removed.length === 0) return;
  const left: string[] = [];
  for (const id of removed) {
    if (known.includes(id)) continue;
    try {
      fs.rmSync(path.join(userData, "Partitions", `profile-${id}`), {
        recursive: true,
        force: true,
      });
    } catch {
      left.push(id);
    }
  }
  try {
    if (left.length > 0) {
      fs.writeFileSync(path.join(userData, REMOVED_FILE), JSON.stringify(left));
    } else {
      fs.rmSync(path.join(userData, REMOVED_FILE), { force: true });
    }
  } catch {}
}
