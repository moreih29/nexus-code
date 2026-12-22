import { describe, expect, test } from "bun:test";
import {
  AGENT_PAGE_UNUSED_MS,
  AGENT_PAGES_IN_ALL,
  AGENT_PAGES_PER_OPENER,
  AgentPagesFull,
} from "../../../../../src/main/features/browser/agent-pages";
import { fakeAgentPages } from "./agent-pages-fake";

const WS = "ws";
const ME = { workspaceId: WS, tabId: "me" };
const OTHER = { workspaceId: WS, tabId: "other" };

describe("AgentPages", () => {
  test("opens a page with a store of its own and lists it with its owner", () => {
    const { pages, created } = fakeAgentPages();
    const id = pages.open(WS, ME, "https://example.com/");
    expect(created).toEqual([
      { tabId: id, partition: `agent-browser-${id}`, headless: { width: 1280, height: 800 } },
    ]);
    expect(pages.list(WS)).toEqual([
      { id, workspaceId: WS, owner: ME, url: "https://example.com/", title: "Page" },
    ]);
    expect(pages.list("elsewhere")).toEqual([]);
  });

  test("limits pages per session and in all", () => {
    const { pages } = fakeAgentPages();
    for (let i = 0; i < AGENT_PAGES_PER_OPENER; i++) pages.open(WS, ME, "https://example.com/");
    expect(() => pages.open(WS, ME, "https://example.com/")).toThrow(AgentPagesFull);
    let opened = AGENT_PAGES_PER_OPENER;
    for (let owner = 0; opened < AGENT_PAGES_IN_ALL; owner++) {
      for (let i = 0; i < AGENT_PAGES_PER_OPENER && opened < AGENT_PAGES_IN_ALL; i++, opened++) {
        pages.open(WS, { workspaceId: WS, tabId: `o${owner}` }, "https://example.com/");
      }
    }
    expect(() => pages.open(WS, OTHER, "https://example.com/")).toThrow(AgentPagesFull);
  });

  test("closes one session's pages and leaves the others", () => {
    const { pages, urls } = fakeAgentPages();
    pages.open(WS, ME, "https://example.com/a");
    pages.open(WS, ME, "https://example.com/b");
    const kept = pages.open(WS, OTHER, "https://example.com/c");
    expect(pages.closeOwnedBy(ME)).toBe(2);
    expect(pages.list().map((page) => page.id)).toEqual([kept]);
    expect([...urls.keys()]).toEqual([kept]);
  });

  test("closes a page left unused, and forgets one that is gone", () => {
    const { pages, urls, clock } = fakeAgentPages();
    const idle = pages.open(WS, ME, "https://example.com/a");
    const busy = pages.open(WS, ME, "https://example.com/b");
    const gone = pages.open(WS, OTHER, "https://example.com/c");
    clock.now += AGENT_PAGE_UNUSED_MS - 1;
    pages.used(busy);
    pages.used(gone);
    urls.delete(gone);
    clock.now += 1;
    expect(pages.list().map((page) => page.id)).toEqual([busy]);
    expect(urls.has(idle)).toBe(false);
  });

  test("tells listeners when pages open and close", () => {
    const { pages } = fakeAgentPages();
    let told = 0;
    pages.onChange(() => told++);
    const id = pages.open(WS, ME, "https://example.com/");
    pages.close(id);
    expect(told).toBe(2);
  });

  test("shares the workspace's store when asked to", () => {
    const { pages, created } = fakeAgentPages();
    pages.open(WS, ME, "https://example.com/", undefined, true);
    expect(created[0]?.partition).toBe("persist:browser");
  });

  test("lets go of a page that became a tab, without closing it", () => {
    const { pages, urls } = fakeAgentPages();
    const id = pages.open(WS, ME, "https://example.com/");
    expect(pages.release(id)).toBe(true);
    expect(pages.list()).toEqual([]);
    expect(urls.has(id)).toBe(true);
    expect(pages.closeOwnedBy(ME)).toBe(0);
    expect(pages.release(id)).toBe(false);
  });

  test("a page one of them opened belongs to the same session, and closes with its opener", async () => {
    const { pages, urls } = fakeAgentPages();
    const owner = { workspaceId: "w", tabId: "t" };
    const opener = pages.open("w", owner, "https://example.com/");
    const child = "cccccccc-0000-4000-8000-000000000001";
    urls.set(child, "https://example.com/child");
    expect(pages.adopt(opener, child)).toBe(true);
    expect(pages.list().find((page) => page.id === child)).toMatchObject({
      owner,
      openedFrom: opener,
    });
    pages.open("w", owner, "https://example.com/2");
    pages.open("w", owner, "https://example.com/3");
    const extra = "cccccccc-0000-4000-8000-000000000002";
    urls.set(extra, "https://example.com/extra");
    expect(pages.adopt(opener, extra)).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(urls.has(extra)).toBe(false);
    expect(pages.adopt("not-headless", child)).toBeNull();
    pages.close(opener);
    expect(urls.has(child)).toBe(false);
    expect(pages.list()).toHaveLength(2);
  });
});
