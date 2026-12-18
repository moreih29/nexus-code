import {
  type AgentPageRegistry,
  AgentPages,
} from "../../../../../src/main/features/browser/agent-pages";
import type { BrowserHostWindow } from "../../../../../src/main/features/browser/registry-support";

export interface FakePages {
  readonly pages: AgentPages;
  readonly urls: Map<string, string>;
  readonly created: { tabId: string; partition: string; headless: unknown }[];
  readonly moves: string[];
  readonly clock: { now: number };
}

export function fakeAgentPages(): FakePages {
  const urls = new Map<string, string>();
  const created: FakePages["created"] = [];
  const moves: string[] = [];
  const clock = { now: 1000 };
  let next = 0;
  const registry: AgentPageRegistry = {
    create: ({ tabId, url, partition, headless }) => {
      urls.set(tabId, url);
      created.push({ tabId, partition, headless });
    },
    destroy: ({ tabId }) => {
      urls.delete(tabId);
    },
    get: (tabId) =>
      urls.has(tabId)
        ? {
            view: {
              webContents: {
                getURL: () => urls.get(tabId) ?? "",
                getTitle: () => "Page",
                on: () => undefined,
              },
            },
          }
        : undefined,
    navigate: ({ tabId, url }) => {
      urls.set(tabId, url);
      moves.push(`goto ${url}`);
    },
    goBack: () => moves.push("back"),
    goForward: () => moves.push("forward"),
    reload: () => moves.push("reload"),
  };
  const win = { isDestroyed: () => false } as unknown as BrowserHostWindow;
  const pages = new AgentPages(
    () => registry,
    () => win,
    () => clock.now,
    () => `bbbbbbbb-0000-4000-8000-${String(++next).padStart(12, "0")}`,
  );
  return { pages, urls, created, moves, clock };
}
