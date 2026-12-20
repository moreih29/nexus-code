import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Cookie, CookiesSetDetails } from "electron";

mock.module("electron", () => ({ app: {}, session: {} }));

const { adoptWorkspaceSignIns } = await import(
  "../../../../../src/main/features/browser/workspace-sign-ins"
);

let dir: string;

function cookieStore(cookies: Cookie[] = []) {
  const saved: CookiesSetDetails[] = [];
  return {
    saved,
    get: async () => cookies,
    set: async (details: CookiesSetDetails) => {
      saved.push(details);
    },
    flushStore: async () => {},
  };
}

function workspaceStore(name: string, usedAt: number): string {
  const folder = path.join(dir, name);
  fs.mkdirSync(path.join(folder, "Network"), { recursive: true });
  const file = path.join(folder, "Network", "Cookies");
  fs.writeFileSync(file, "");
  fs.utimesSync(file, usedAt, usedAt);
  return folder;
}

function cookie(over: Partial<Cookie>): Cookie {
  return {
    name: "sid",
    value: "one",
    domain: ".example.com",
    path: "/",
    secure: true,
    httpOnly: true,
    session: false,
    hostOnly: false,
    expirationDate: 2_000_000_000,
    sameSite: "lax",
    ...over,
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-sign-ins-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("adoptWorkspaceSignIns", () => {
  test("carries a workspace's lasting cookies into the store every workspace shares", async () => {
    const folder = workspaceStore("browser-ws-1", 100);
    const shared = cookieStore();
    const old = cookieStore([cookie({}), cookie({ name: "tmp", session: true })]);

    const adopted = await adoptWorkspaceSignIns({
      partitionsDir: dir,
      shared,
      open: () => old,
    });

    expect(adopted).toBe(1);
    expect(shared.saved).toEqual([
      {
        url: "https://example.com/",
        name: "sid",
        value: "one",
        domain: ".example.com",
        path: "/",
        secure: true,
        httpOnly: true,
        expirationDate: 2_000_000_000,
        sameSite: "lax",
      },
    ]);
    expect(fs.existsSync(path.join(folder, "nexus-adopted"))).toBe(true);
  });

  test("the workspace used last wins, and a cookie the shared store has stays", async () => {
    workspaceStore("browser-old", 100);
    workspaceStore("browser-new", 200);
    const shared = cookieStore([cookie({ name: "kept", value: "shared" })]);
    const stores: Record<string, ReturnType<typeof cookieStore>> = {
      "persist:browser-old": cookieStore([cookie({ value: "old" })]),
      "persist:browser-new": cookieStore([
        cookie({ value: "new" }),
        cookie({ name: "kept", value: "workspace" }),
      ]),
    };

    await adoptWorkspaceSignIns({
      partitionsDir: dir,
      shared,
      open: (partition) => stores[partition] as never,
    });

    expect(shared.saved.map((saved) => `${saved.name}=${saved.value}`)).toEqual(["sid=new"]);
  });

  test("a host-only cookie is carried without a domain", async () => {
    workspaceStore("browser-ws-1", 100);
    const shared = cookieStore();

    await adoptWorkspaceSignIns({
      partitionsDir: dir,
      shared,
      open: () => cookieStore([cookie({ domain: "example.com", hostOnly: true })]),
    });

    expect(shared.saved[0]?.domain).toBeUndefined();
    expect(shared.saved[0]?.url).toBe("https://example.com/");
  });

  test("a store carried over before is removed and not read again", async () => {
    const folder = workspaceStore("browser-ws-1", 100);
    fs.writeFileSync(path.join(folder, "nexus-adopted"), "");
    const open = mock(() => cookieStore([cookie({})]));

    const adopted = await adoptWorkspaceSignIns({
      partitionsDir: dir,
      shared: cookieStore(),
      open,
    });

    expect(adopted).toBe(0);
    expect(open).not.toHaveBeenCalled();
    expect(fs.existsSync(folder)).toBe(false);
  });

  test("the shared store's own folder is left alone", async () => {
    fs.mkdirSync(path.join(dir, "browser"), { recursive: true });

    await adoptWorkspaceSignIns({
      partitionsDir: dir,
      shared: cookieStore(),
      open: () => cookieStore(),
    });

    expect(fs.existsSync(path.join(dir, "browser"))).toBe(true);
  });
});
