import { describe, expect, test } from "bun:test";
import { CLI_COMMANDS } from "../../../../../src/main/features/cli/commands";
import type { CliServices } from "../../../../../src/main/features/cli/context";
import { runCli } from "../../../../../src/main/features/cli/registry";
import { type FakePages, fakeAgentPages } from "../../features/browser/agent-pages-fake";
import { APP, CLAUDE_TAB, contextFor, type FakeApp, fakeApp, SHELL_TAB } from "../fake-services";

function appWithPages(): { app: FakeApp; fake: FakePages } {
  const app = fakeApp();
  const fake = fakeAgentPages();
  (app.services as { agentBrowsers?: CliServices["agentBrowsers"] }).agentBrowsers = fake.pages;
  return { app, fake };
}

function nexus(app: FakeApp, argv: string[], tabId = SHELL_TAB) {
  return runCli(CLI_COMMANDS, contextFor(app, argv, { workspaceId: APP, tabId }));
}

async function openHeadless(app: FakeApp, tabId = SHELL_TAB): Promise<string> {
  const result = await nexus(
    app,
    ["browser", "open", "https://example.com/", "--headless", "--json"],
    tabId,
  );
  return JSON.parse(result.stdout).tabId;
}

describe("headless browser tabs", () => {
  test("opens one without asking the app for a tab", async () => {
    const { app, fake } = appWithPages();
    const id = await openHeadless(app);
    expect(fake.created.map((page) => page.tabId)).toEqual([id]);
    expect(app.uiCalls.some((call) => call.op === "browser.open")).toBe(false);
  });

  test("a session's commands use its own headless tab without --tab", async () => {
    const { app } = appWithPages();
    const id = await openHeadless(app);
    await nexus(app, ["browser", "snapshot"]);
    expect(app.browser.calls.at(-1)).toMatchObject({ op: "snapshot", tabId: id });
  });

  test("another session cannot drive it, and still gets the tab bar's tab by default", async () => {
    const { app } = appWithPages();
    const id = await openHeadless(app);
    const refused = await nexus(app, ["browser", "snapshot", "--tab", id], CLAUDE_TAB);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("only that session drives it");
    const own = await nexus(app, ["browser", "snapshot"], CLAUDE_TAB);
    expect(own.exitCode).toBe(0);
    expect(app.browser.calls.at(-1)?.tabId).not.toBe(id);
  });

  test("goes to an address through the page, not the app's tab", async () => {
    const { app, fake } = appWithPages();
    await openHeadless(app);
    await nexus(app, ["browser", "goto", "https://example.org/"]);
    await nexus(app, ["browser", "reload"]);
    expect(fake.moves).toEqual(["goto https://example.org/", "reload"]);
    expect(app.uiCalls.some((call) => call.op === "browser.navigate")).toBe(false);
  });

  test("has no developer tools, and closes", async () => {
    const { app, fake } = appWithPages();
    const id = await openHeadless(app);
    const devtools = await nexus(app, ["browser", "devtools", id]);
    expect(devtools.stderr).toContain("has no developer tools");
    const closed = await nexus(app, ["browser", "close"]);
    expect(closed.exitCode).toBe(0);
    expect(fake.urls.has(id)).toBe(false);
  });

  test("lists its page from the origin, not from where its view is kept", async () => {
    const { app } = appWithPages();
    const id = await openHeadless(app);
    app.browser.views.set(id, {
      visible: false,
      bounds: { x: -1279, y: -799, width: 1280, height: 800 },
    });
    const listed = JSON.parse((await nexus(app, ["browser", "list", "--json"])).stdout);
    expect(listed.find((tab: { id: string }) => tab.id === id).bounds).toEqual({
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
    });
  });

  test("lists whose it is", async () => {
    const { app } = appWithPages();
    await openHeadless(app);
    expect((await nexus(app, ["browser", "list"])).stdout).toContain("headless, this session's");
    expect((await nexus(app, ["browser", "list"], CLAUDE_TAB)).stdout).toContain(
      "headless, opened by",
    );
  });

  test("puts its own headless tab in the tab bar, keeping the tab's ID", async () => {
    const { app } = appWithPages();
    const id = await openHeadless(app);
    const shown = await nexus(app, ["browser", "show"]);
    expect(shown.exitCode).toBe(0);
    expect(app.uiCalls.find((call) => call.op === "browser.showHeadless")?.args).toMatchObject({
      tabId: id,
      url: "https://example.com/",
    });
    const refused = await nexus(app, ["browser", "show", "--tab", id], CLAUDE_TAB);
    expect(refused.stderr).toContain("only that session drives it");
  });

  test("takes --signed-in only with --headless", async () => {
    const { app, fake } = appWithPages();
    const alone = await nexus(app, ["browser", "open", "https://example.com/", "--signed-in"]);
    expect(alone.exitCode).not.toBe(0);
    await nexus(app, ["browser", "open", "https://example.com/", "--headless", "--signed-in"]);
    expect(fake.created[0]?.partition).toBe("persist:browser");
  });
});
