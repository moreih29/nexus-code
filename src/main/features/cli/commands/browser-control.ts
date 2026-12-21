import { CliUsageError, exactArgs, type ParsedArgs, parseDuration } from "../args";
import type { ConsoleEntry } from "../browser/console-log";
import type { BrowserWaitCondition } from "../browser/driver";
import { cancelledText, cleanPicked, formatPick } from "../browser/pick";
import { CliError } from "../context";
import { callerPath } from "../paths";
import { type CliCommand, output } from "../registry";
import { mayExecute } from "../sandbox";

import {
  browserClick,
  browserDialog,
  browserDrag,
  browserFill,
  browserHover,
  browserInspect,
  browserPress,
  browserScroll,
  browserSnapshot,
  browserText,
  browserType,
  browserUpload,
  DEFAULT_BROWSER_WAIT_MS,
  DEFAULT_PICK_WAIT_MS,
  MAX_BROWSER_WAIT_MS,
  PAGE_FLAGS,
  pageOf,
  picturePath,
  textOf,
} from "./browser-control-actions";
import { refuseHeadless } from "./browser-tabs";

const browserScreenshot: CliCommand = {
  path: ["browser", "screenshot"],
  summary: "Save a PNG of a browser tab's page",
  details:
    "Saved where --out says, from this directory, or in the temp directory. Works for tabs\n" +
    "that are not shown, too. --element takes a ref from the last snapshot or a CSS selector\n" +
    "that matches one element, and scrolls it into view.",
  flags: {
    out: { type: "string", value: "FILE", description: "Save it as FILE" },
    full: { type: "boolean", description: "The whole page, not only what fits the tab" },
    element: { type: "string", value: "ELEMENT", description: "Only this element, cut to it" },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const element = flags.element as string | undefined;
    if (element !== undefined && flags.full === true) {
      throw new CliUsageError("give --full or --element, not both");
    }
    const { workspace, tab } = await pageOf(ctx, flags, false);
    const base64 = await ctx.services.browser.screenshot(tab.id, {
      full: flags.full === true,
      ...(element === undefined ? {} : { element }),
    });
    const file =
      flags.out === undefined
        ? picturePath(ctx, tab, "browser")
        : callerPath(ctx, flags.out as string);
    return output(
      `Saved ${file}`,
      { tabId: tab.id, workspaceId: workspace.id, path: file },
      { files: [{ path: file, base64 }] },
    );
  },
};

function printable(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2) ?? String(value);
}

const browserEval: CliCommand = {
  path: ["browser", "eval"],
  summary: "Run JavaScript in a browser tab's page and print what it gives",
  args: "<script...>",
  details:
    "The script runs as the console runs it: await works, and the last expression is the\n" +
    'result, printed as JSON unless a string. "-" reads the script from standard input.',
  flags: PAGE_FLAGS,
  async run(ctx, { positionals, flags }) {
    const script = textOf(ctx, positionals, "script");
    const { workspace, tab } = await pageOf(ctx, flags, false);
    await mayExecute(ctx, workspace, { kind: "browserControl", detail: tab.title, body: script });
    const value = await ctx.services.browser.evaluate(tab.id, script);
    return output(printable(value), {
      tabId: tab.id,
      workspaceId: workspace.id,
      value: value ?? null,
    });
  },
};

export function clockTime(at: number): string {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

export function consoleShown(
  all: readonly ConsoleEntry[],
  options: { errors: boolean; page: boolean },
): ConsoleEntry[] {
  let lastLoad = -1;
  all.forEach((e, i) => {
    if (e.level === "page") lastLoad = i;
  });
  const since = options.page && lastLoad >= 0 ? all.slice(lastLoad) : all;
  const kept = options.errors
    ? since.filter((e) => e.level === "error" || e.level === "warning" || e.level === "page")
    : since;
  return kept.filter(
    (e, i) => e.level !== "page" || (kept[i + 1] !== undefined && kept[i + 1]?.level !== "page"),
  );
}

const browserConsole: CliCommand = {
  path: ["browser", "console"],
  summary: "Print what a browser tab's pages logged to the console",
  details: "The last 500 messages since the tab opened, each under the page that logged it.",
  flags: {
    errors: { type: "boolean", description: "Only errors and warnings" },
    page: { type: "boolean", description: "Only the page shown now" },
    clear: { type: "boolean", description: "Forget the messages once printed" },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const { workspace, tab } = await pageOf(ctx, flags, false);
    const all = ctx.services.browser.console(tab.id, flags.clear === true);
    const entries = consoleShown(all, { errors: flags.errors === true, page: flags.page === true });
    const lines = entries.map((e) =>
      e.level === "page"
        ? `${clockTime(e.at)} ── loaded ${e.text}`
        : `${clockTime(e.at)} ${e.level.padEnd(7)} ${e.text}${e.source ? `  (${e.source})` : ""}`,
    );
    return output(lines.length > 0 ? lines.join("\n") : "No console messages.", {
      tabId: tab.id,
      workspaceId: workspace.id,
      entries,
    });
  },
};

function waitCondition(flags: ParsedArgs["flags"]): BrowserWaitCondition {
  const gone = flags.gone === true;
  const given = ["text", "selector", "url"].filter((f) => flags[f] !== undefined);
  if (given.length > 1) throw new CliUsageError("give one of --text, --selector and --url");
  if (gone && (given[0] === undefined || given[0] === "url")) {
    throw new CliUsageError("--gone goes with --text or --selector");
  }
  if (flags.text !== undefined) return { kind: "text", text: flags.text as string, gone };
  if (flags.selector !== undefined)
    return { kind: "selector", selector: flags.selector as string, gone };
  if (flags.url !== undefined) {
    try {
      return { kind: "url", pattern: new RegExp(flags.url as string) };
    } catch {
      throw new CliUsageError(`--url takes a regular expression, not ${JSON.stringify(flags.url)}`);
    }
  }
  return { kind: "load" };
}

function waitedFor(condition: BrowserWaitCondition): string {
  switch (condition.kind) {
    case "load":
      return "the page to load";
    case "url":
      return `a URL matching ${condition.pattern.source}`;
    case "text":
      return `${condition.gone ? "the text to go" : "the text"} ${JSON.stringify(condition.text)}`;
    case "selector":
      return `${condition.gone ? "no element" : "an element"} matching ${condition.selector}`;
  }
}

const browserWait: CliCommand = {
  path: ["browser", "wait"],
  summary: "Wait until a browser tab's page has loaded, or shows or loses something",
  details:
    "Without --text, --selector or --url it waits for the page to load. Exits 124 when the\n" +
    "wait runs out.",
  flags: {
    text: { type: "string", value: "TEXT", description: "Until the page shows TEXT" },
    selector: {
      type: "string",
      value: "CSS",
      description: "Until an element matching CSS is visible",
    },
    url: { type: "string", value: "REGEX", description: "Until the tab's URL matches REGEX" },
    gone: { type: "boolean", description: "With --text or --selector: until it is gone" },
    timeout: {
      type: "string",
      value: "DURATION",
      description: "Give up after DURATION (default 30s, at most 10m)",
    },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const condition = waitCondition(flags);
    const timeoutMs =
      flags.timeout === undefined
        ? DEFAULT_BROWSER_WAIT_MS
        : parseDuration(flags.timeout as string, "timeout");
    if (timeoutMs > MAX_BROWSER_WAIT_MS) throw new CliUsageError("--timeout is at most 10m");
    const { workspace, tab } = await pageOf(ctx, flags, false);
    const met = await ctx.services.browser.waitFor(tab.id, condition, timeoutMs);
    const what = waitedFor(condition);
    return output(
      met ? `Done waiting for ${what}.` : `Gave up waiting for ${what}.`,
      { tabId: tab.id, workspaceId: workspace.id, met },
      met ? {} : { exitCode: 124 },
    );
  },
};

const browserPick: CliCommand = {
  path: ["browser", "pick"],
  summary: "Wait for the user to click an element in a browser tab, and describe it",
  details:
    "Shows the tab and highlights what is under the mouse; the user's click picks that element\n" +
    "instead of clicking it, and Esc cancels. Prints its role and name, a ref that browser click,\n" +
    "fill and type take, a CSS selector (none inside a shadow root), where it is, its text and\n" +
    "HTML, and saves a PNG of it in the temp directory; in a development build of a React, Vue,\n" +
    "Svelte or Angular app, also the component it is in, its source file and props. Exits 124\n" +
    "when no element is picked in time. While it waits, click, fill, type and press on that tab\n" +
    "are refused.",
  flags: {
    timeout: {
      type: "string",
      value: "DURATION",
      description: "Give up after DURATION (default 2m, at most 10m)",
    },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const timeoutMs =
      flags.timeout === undefined
        ? DEFAULT_PICK_WAIT_MS
        : parseDuration(flags.timeout as string, "timeout");
    if (timeoutMs > MAX_BROWSER_WAIT_MS) throw new CliUsageError("--timeout is at most 10m");
    const { workspace, tab } = await pageOf(ctx, flags, false);
    refuseHeadless(tab, "page for the user to click in");
    await ctx.services.ui("tab.show", { workspaceId: workspace.id, tabId: tab.id });
    const result = await ctx.services.browser.pick(tab.id, {
      timeoutMs,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const ids = { tabId: tab.id, workspaceId: workspace.id };
    if ("cancelled" in result) {
      if (result.cancelled !== "timeout") throw new CliError(cancelledText(result.cancelled));
      return output("No element was picked in time.", { ...ids, picked: null }, { exitCode: 124 });
    }
    const { png, clip: _clip, ...el } = cleanPicked(result.picked);
    const file = png === undefined ? undefined : picturePath(ctx, tab, "pick");
    return output(
      formatPick(result.picked, file),
      { ...ids, picked: { ...el, screenshot: file ?? null } },
      png === undefined || file === undefined ? {} : { files: [{ path: file, base64: png }] },
    );
  },
};

export const browserControlCommands: CliCommand[] = [
  browserSnapshot,
  browserText,
  browserInspect,
  browserClick,
  browserHover,
  browserDrag,
  browserScroll,
  browserFill,
  browserType,
  browserPress,
  browserUpload,
  browserDialog,
  browserScreenshot,
  browserEval,
  browserConsole,
  browserWait,
  browserPick,
];
