import { expect, test } from "bun:test";
import { CLI_COMMANDS } from "../../../../src/main/features/cli/commands";
import { commandHelp, overviewHelp, runCli } from "../../../../src/main/features/cli/registry";
import { APP, contextFor, fakeApp, SHELL_TAB } from "./fake-services";

const listed = CLI_COMMANDS.filter((command) => !command.hidden);

async function nexus(argv: string[]) {
  return runCli(CLI_COMMANDS, contextFor(fakeApp(), argv, { workspaceId: APP, tabId: SHELL_TAB }));
}

test("nexus help names every group's commands in a line, and stays short", () => {
  const index = overviewHelp(CLI_COMMANDS);
  expect(index.length).toBeLessThan(3_000);
  expect(index).toContain("  status — Show where this terminal is");
  expect(index).toMatch(/^ {2}browser: list, .*snapshot, text, .*record$/m);
  expect(index).not.toContain("Print a browser tab's page as an accessibility tree");
  for (const group of new Set(listed.map((command) => command.path[0]))) {
    expect(index).toMatch(new RegExp(`^ {2}${group}[: ]`, "m"));
  }
});

test("nexus help all has every command's summary", () => {
  const all = overviewHelp(CLI_COMMANDS, "all");
  for (const command of listed) expect(all).toContain(`${command.summary}\n`);
});

test("a group's help gives each command's own flags, the shared ones once, and its guide", () => {
  const browser = overviewHelp(CLI_COMMANDS, "browser");
  expect(browser).toContain(
    "  snapshot [--within ELEMENT --find TEXT --max-lines N] — Print a browser tab's page",
  );
  expect(browser).toContain("  text [element] [--max-chars N] — ");
  expect(browser).toContain('Open a page with "nexus browser open URL --headless"');
  expect(browser.match(/^--tab TAB: /gm)).toHaveLength(1);
  expect(browser).not.toMatch(/\[[^\]]*--tab /);
});

test("a command's help ends with the global flags in one line", () => {
  const snapshot = listed.find((command) => command.path.join(" ") === "browser snapshot");
  expect(snapshot).toBeDefined();
  if (!snapshot) return;
  expect(commandHelp(snapshot).trimEnd().split("\n").at(-1)).toBe(
    "global flags: --json, --jsonl, --help",
  );
});

test("--help on a group and help on a command print those helps", async () => {
  const group = await nexus(["browser", "--help"]);
  expect(group.exitCode).toBe(0);
  expect(group.stdout).toStartWith("nexus browser <command>");
  expect((await nexus(["help", "browser", "text"])).stdout).toStartWith(
    "usage: nexus browser text [element] [flags]",
  );
  const unknown = await nexus(["help", "nothing"]);
  expect(unknown.exitCode).toBe(2);
  expect(unknown.stderr).toBe('nexus: unknown command "nothing". Run "nexus help".\n');
});
