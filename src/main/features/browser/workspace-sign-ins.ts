import fs from "node:fs";
import path from "node:path";
import { app, type Cookie, type CookiesSetDetails, session } from "electron";
import { BROWSER_PARTITION } from "../../../shared/browser/partition";
import { createLogger } from "../../../shared/log/main";

const logger = createLogger("browser-sign-ins");

const ADOPTED = "nexus-adopted";

export interface CookieStore {
  get(filter: Record<string, never>): Promise<Cookie[]>;
  set(details: CookiesSetDetails): Promise<void>;
  flushStore(): Promise<void>;
}

export interface WorkspaceSignInDeps {
  readonly partitionsDir: string;
  readonly shared: CookieStore;
  open(partition: string): CookieStore;
}

function cookieKey(cookie: Cookie): string {
  return `${cookie.domain ?? ""}|${cookie.path ?? ""}|${cookie.name}`;
}

function cookieDetails(cookie: Cookie): CookiesSetDetails {
  const host = (cookie.domain ?? "").replace(/^\./, "");
  return {
    url: `${cookie.secure ? "https" : "http"}://${host}${cookie.path ?? "/"}`,
    name: cookie.name,
    value: cookie.value,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    expirationDate: cookie.expirationDate,
    sameSite: cookie.sameSite,
    ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
  };
}

function usedAt(dir: string): number | null {
  for (const file of [path.join(dir, "Network", "Cookies"), path.join(dir, "Cookies")]) {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {}
  }
  return null;
}

export async function adoptWorkspaceSignIns(deps: WorkspaceSignInDeps): Promise<number> {
  let names: string[];
  try {
    names = fs.readdirSync(deps.partitionsDir).filter((name) => name.startsWith("browser-"));
  } catch {
    return 0;
  }
  const waiting: { name: string; dir: string; usedAt: number }[] = [];
  for (const name of names) {
    const dir = path.join(deps.partitionsDir, name);
    const used = fs.existsSync(path.join(dir, ADOPTED)) ? null : usedAt(dir);
    if (used === null) fs.rmSync(dir, { recursive: true, force: true });
    else waiting.push({ name, dir, usedAt: used });
  }
  if (waiting.length === 0) return 0;

  const kept = new Set((await deps.shared.get({})).map(cookieKey));
  let adopted = 0;
  for (const { name, dir } of waiting.sort((a, b) => b.usedAt - a.usedAt)) {
    try {
      for (const cookie of await deps.open(`persist:${name}`).get({})) {
        if (cookie.session || kept.has(cookieKey(cookie))) continue;
        kept.add(cookieKey(cookie));
        await deps.shared.set(cookieDetails(cookie)).then(
          () => adopted++,
          () => {},
        );
      }
      fs.writeFileSync(path.join(dir, ADOPTED), "");
    } catch (error) {
      logger.warn(`a workspace's browser sign-ins were not carried over: ${String(error)}`);
    }
  }
  await deps.shared.flushStore();
  logger.info(
    `carried ${adopted} sign-in cookies over from ${waiting.length} workspace browser stores`,
  );
  return adopted;
}

export function carryWorkspaceSignInsOver(): void {
  void adoptWorkspaceSignIns({
    partitionsDir: path.join(app.getPath("userData"), "Partitions"),
    shared: session.fromPartition(BROWSER_PARTITION).cookies,
    open: (partition) => session.fromPartition(partition).cookies,
  }).catch((error: unknown) => {
    logger.warn(`browser sign-ins were not carried over: ${String(error)}`);
  });
}
