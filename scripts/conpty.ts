import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

export const CONPTY_VERSION = "1.25.261109001";
const URL = `https://api.nuget.org/v3-flatcontainer/microsoft.windows.console.conpty/${CONPTY_VERSION}/microsoft.windows.console.conpty.${CONPTY_VERSION}.nupkg`;
const SHA256 = "3d77f535df848e44225c2a8912ac844fecb23f3057732b639f3034b587496f09";
const ROOT = join(import.meta.dir, "..");
const CACHE = join(
  ROOT,
  "dist",
  "conpty",
  `microsoft.windows.console.conpty.${CONPTY_VERSION}.nupkg`,
);
const LICENSE = join(ROOT, "resources", "conpty", "LICENSE.txt");

export const CONPTY_TARGETS = [
  { arch: "amd64", nuget: "x64" },
  { arch: "arm64", nuget: "arm64" },
] as const;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function unzipEntries(zip: Buffer, names: readonly string[]): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("conpty: no zip end record");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const wanted = new Set(names);
  const found = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("conpty: bad zip directory");
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (!wanted.has(name)) continue;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + compressed);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : null;
    if (!data || data.length !== size)
      throw new Error(`conpty: cannot read ${name} from the package`);
    found.set(name, data);
  }
  const missing = names.filter((name) => !found.has(name));
  if (missing.length) throw new Error(`conpty: ${missing.join(", ")} not in the package`);
  return found;
}

async function nupkg(): Promise<Buffer> {
  if (existsSync(CACHE)) {
    const cached = readFileSync(CACHE);
    if (sha256(cached) === SHA256) return cached;
  }
  const response = await fetch(URL);
  if (!response.ok) throw new Error(`conpty: ${response.status} from ${URL}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const got = sha256(bytes);
  if (got !== SHA256) throw new Error(`conpty: SHA-256 ${got}, not ${SHA256}`);
  mkdirSync(join(ROOT, "dist", "conpty"), { recursive: true });
  writeFileSync(`${CACHE}.part`, bytes);
  renameSync(`${CACHE}.part`, CACHE);
  return bytes;
}

export async function addConpty(agentDir: string): Promise<void> {
  const paths = CONPTY_TARGETS.flatMap(({ nuget }) => [
    `runtimes/win-${nuget}/native/conpty.dll`,
    `build/native/runtimes/${nuget}/OpenConsole.exe`,
  ]);
  const entries = unzipEntries(await nupkg(), paths);
  for (const { arch, nuget } of CONPTY_TARGETS) {
    const dir = join(agentDir, `conpty-windows-${arch}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "conpty.dll"),
      entries.get(`runtimes/win-${nuget}/native/conpty.dll`) as Buffer,
    );
    writeFileSync(
      join(dir, "OpenConsole.exe"),
      entries.get(`build/native/runtimes/${nuget}/OpenConsole.exe`) as Buffer,
    );
    copyFileSync(LICENSE, join(dir, "LICENSE.txt"));
    console.log(`conpty: ${CONPTY_VERSION} for windows-${arch} in ${dir}`);
  }
}

if (import.meta.main) {
  await addConpty(join(ROOT, "dist", "agent"));
}
