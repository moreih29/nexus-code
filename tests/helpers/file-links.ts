import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function canLinkFiles(): boolean {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-link-probe-"));
  try {
    fs.writeFileSync(path.join(dir, "target"), "");
    fs.symlinkSync(path.join(dir, "target"), path.join(dir, "link"));
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const fileLinksAllowed = canLinkFiles();
