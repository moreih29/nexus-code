import type { CliTabInfo } from "../../../../shared/cli/ui";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, exactArgs, type ParsedArgs } from "../args";
import { dialogText } from "../browser/dialog";
import type { BrowserScroll } from "../browser/driver";
import { BROWSER_KEYS_HELP } from "../browser/keys";
import { cleanPicked, formatPick } from "../browser/pick";
import { type CliContext, CliError, mayChange, resolveWorkspace } from "../context";
import { callerPath } from "../paths";
import { type CliCommand, output } from "../registry";
import { TAB_FLAG } from "./browser";
import { resolveBrowser } from "./browser-tabs";
import { WORKSPACE_FLAG } from "./flags";

export const PAGE_FLAGS = { tab: TAB_FLAG, workspace: WORKSPACE_FLAG } as const;

const DEFAULT_SNAPSHOT_LINES = 400;
export const DEFAULT_BROWSER_WAIT_MS = 30_000;
export const MAX_BROWSER_WAIT_MS = 10 * 60_000;
export const DEFAULT_PICK_WAIT_MS = 2 * 60_000;

interface Page {
  readonly workspace: WorkspaceMeta;
  readonly tab: CliTabInfo;
}

export async function pageOf(
  ctx: CliContext,
  flags: ParsedArgs["flags"],
  changes: boolean,
): Promise<Page> {
  const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
  const tab = await resolveBrowser(ctx, workspace, flags.tab as string | undefined);
  if (changes) await mayChange(ctx, workspace, { kind: "browserControl", detail: tab.title });
  return { workspace, tab };
}

export function textOf(ctx: CliContext, words: readonly string[], what: string): string {
  if (words.length === 0) throw new CliUsageError(`missing <${what}>`);
  if (words.length === 1 && words[0] === "-")
    return (ctx.invocation.stdin ?? "").replace(/\r?\n$/, "");
  return words.join(" ");
}

const TARGET_DETAILS =
  "ELEMENT: a ref from the last snapshot (e12), or a CSS selector matching one element\n" +
  "of the page itself; elements inside frames take refs.";

const READ_TARGET =
  "ELEMENT: a ref (e12), a CSS selector (every match, up to 20), or, when no selector\n" +
  "matches, a role such as main or form.";

export const browserSnapshot: CliCommand = {
  path: ["browser", "snapshot"],
  summary: "Print a browser tab's page as an accessibility tree, with refs",
  details:
    "Refs (e1, e2, ...) are good until the next snapshot or page load, frames included.\n" +
    `--find keeps only lines with TEXT and what they are in.\n${READ_TARGET}`,
  flags: {
    within: {
      type: "string",
      value: "ELEMENT",
      description: "Only these elements and what is inside them",
    },
    find: {
      type: "string",
      value: "TEXT",
      description: "Only lines with this text (any case), with what they are in",
    },
    "max-lines": {
      type: "number",
      value: "N",
      description: `Print at most N lines (default ${DEFAULT_SNAPSHOT_LINES})`,
    },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const maxLines = (flags["max-lines"] as number | undefined) ?? DEFAULT_SNAPSHOT_LINES;
    if (maxLines < 1) throw new CliUsageError("--max-lines is at least 1");
    const find = flags.find as string | undefined;
    if (find !== undefined && find.trim() === "") throw new CliUsageError("--find takes text");
    const { workspace, tab } = await pageOf(ctx, flags, false);
    const snap = await ctx.services.browser.snapshot(tab.id, {
      maxLines,
      ...(flags.within === undefined ? {} : { within: flags.within as string }),
      ...(find === undefined ? {} : { find }),
    });
    const empty = find === undefined ? "(the page shows nothing)" : `(nothing has ${find})`;
    const lines = [`${snap.title || "(untitled)"} — ${snap.url}`, snap.text || empty];
    if (snap.omitted > 0) {
      lines.push(
        `… ${snap.omitted} more lines; narrow with --within or --find, or raise --max-lines`,
      );
    }
    return output(lines.join("\n"), {
      tabId: tab.id,
      workspaceId: workspace.id,
      url: snap.url,
      title: snap.title,
      snapshot: snap.text,
      omitted: snap.omitted,
    });
  },
};

const DEFAULT_TEXT_CHARS = 10_000;

export const browserText: CliCommand = {
  path: ["browser", "text"],
  summary: "Print the text of a browser tab's page, or of elements in it",
  args: "[element]",
  details:
    "The text as shown; a field's value; a select's chosen option; a frame's page.\n" +
    `Without ELEMENT, the page itself, frames left out.\n${READ_TARGET}`,
  flags: {
    "max-chars": {
      type: "number",
      value: "N",
      description: `Print at most N characters (default ${DEFAULT_TEXT_CHARS})`,
    },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    if (positionals.length > 1) throw new CliUsageError(`unexpected argument "${positionals[1]}"`);
    const [target] = positionals;
    const maxChars = (flags["max-chars"] as number | undefined) ?? DEFAULT_TEXT_CHARS;
    if (maxChars < 1) throw new CliUsageError("--max-chars is at least 1");
    const { workspace, tab } = await pageOf(ctx, flags, false);
    const read = await ctx.services.browser.text(tab.id, target);
    let left = maxChars;
    let cut = 0;
    const parts = read.texts.map(({ label, text }) => {
      const clean = text.replace(/\n{3,}/g, "\n\n").trim();
      const shown = clean.slice(0, Math.max(0, left));
      left -= shown.length;
      cut += clean.length - shown.length;
      return read.texts.length > 1 ? `── ${label}\n${shown}` : shown;
    });
    const lines = [parts.join("\n") || "(no text)"];
    if (cut > 0)
      lines.push(`… ${cut} more characters; read less with an element, or raise --max-chars`);
    return output(lines.join("\n"), {
      tabId: tab.id,
      workspaceId: workspace.id,
      url: read.url,
      title: read.title,
      texts: read.texts,
    });
  },
};

export function picturePath(ctx: CliContext, tab: CliTabInfo, kind: string): string {
  return callerPath(
    ctx,
    `nexus-${kind}-${shortId(tab.id)}-${ctx.services.clock.now()}.png`,
    ctx.invocation.tempDir,
  );
}

export const browserInspect: CliCommand = {
  path: ["browser", "inspect"],
  summary: "Describe an element of a browser tab's page, as browser pick does",
  args: "<element>",
  details:
    `${TARGET_DETAILS}\n` +
    "Prints its role and name, its ref, a CSS selector that finds it again (none inside a\n" +
    "shadow root), where it is, its text and HTML, and saves a PNG of it in the temp\n" +
    "directory. It is scrolled into view first. In a development build of a React, Vue,\n" +
    "Svelte or Angular app, it also names the component the element is in, the source file\n" +
    "that writes it and the component's props.",
  flags: PAGE_FLAGS,
  async run(ctx, { positionals, flags }) {
    const [target] = exactArgs(positionals, "element") as [string];
    const { workspace, tab } = await pageOf(ctx, flags, false);
    const inspected = await ctx.services.browser.inspect(tab.id, target);
    const { png, clip: _clip, ...el } = cleanPicked(inspected);
    const file = png === undefined ? undefined : picturePath(ctx, tab, "inspect");
    return output(
      formatPick(inspected, file),
      { tabId: tab.id, workspaceId: workspace.id, element: { ...el, screenshot: file ?? null } },
      png === undefined || file === undefined ? {} : { files: [{ path: file, base64: png }] },
    );
  },
};

export const browserClick: CliCommand = {
  path: ["browser", "click"],
  summary: "Click an element in a browser tab",
  args: "<element>",
  details:
    `${TARGET_DETAILS}\nRefused when something else covers its middle, unless --force. Says so\n` +
    "when nothing on the page changed within 1 s, as when a click missed.",
  flags: {
    double: { type: "boolean", description: "Double-click" },
    right: { type: "boolean", description: "Click with the right button" },
    force: { type: "boolean", description: "Click its spot even when something covers it" },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    const [target] = exactArgs(positionals, "element") as [string];
    const { workspace, tab } = await pageOf(ctx, flags, true);
    const done = await ctx.services.browser.click(tab.id, target, {
      double: flags.double === true,
      force: flags.force === true,
      ...(flags.right === true ? { right: true } : {}),
    });
    return output(done.text, {
      tabId: tab.id,
      workspaceId: workspace.id,
      url: done.url,
      navigated: done.navigated,
    });
  },
};

function acted(page: Page, done: { url: string; navigated: boolean }) {
  return {
    tabId: page.tab.id,
    workspaceId: page.workspace.id,
    url: done.url,
    navigated: done.navigated,
  };
}

export const browserHover: CliCommand = {
  path: ["browser", "hover"],
  summary: "Move the mouse over an element in a browser tab",
  args: "<element>",
  details:
    `${TARGET_DETAILS}\nThe mouse stays there, so menus and tooltips it opens stay open for a\n` +
    "snapshot or a screenshot. Refused when something else covers it, unless --force.",
  flags: {
    force: { type: "boolean", description: "Hover its spot even when something covers it" },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    const [target] = exactArgs(positionals, "element") as [string];
    const page = await pageOf(ctx, flags, true);
    const done = await ctx.services.browser.hover(page.tab.id, target, {
      force: flags.force === true,
    });
    return output(done.text, acted(page, done));
  },
};

export const browserDrag: CliCommand = {
  path: ["browser", "drag"],
  summary: "Drag an element onto another in a browser tab",
  args: "<element> <onto>",
  details:
    `${TARGET_DETAILS}\nThe mouse presses on the first, moves to the middle of the second and lets\n` +
    "go. Pages that use HTML drag and drop get its events; ones that follow the mouse get\n" +
    "its moves.",
  flags: PAGE_FLAGS,
  async run(ctx, { positionals, flags }) {
    const [from, to] = exactArgs(positionals, "element", "onto") as [string, string];
    const page = await pageOf(ctx, flags, true);
    const done = await ctx.services.browser.drag(page.tab.id, from, to);
    return output(done.text, acted(page, done));
  },
};

const SCROLL_WAYS = ["up", "down", "left", "right"] as const;
const SCROLL_ENDS = ["top", "bottom"] as const;

function scrollOf(where: string, by: number | undefined, wheel: boolean): BrowserScroll {
  const word = where.toLowerCase();
  const way = SCROLL_WAYS.find((w) => w === word);
  if (way) {
    if (by !== undefined && by <= 0) throw new CliUsageError("--by is a distance above 0");
    return {
      kind: "by",
      way,
      ...(by === undefined ? {} : { amount: by }),
      ...(wheel ? { wheel } : {}),
    };
  }
  if (wheel) throw new CliUsageError("--wheel goes with up, down, left or right");
  if (by !== undefined) throw new CliUsageError("--by goes with up, down, left or right");
  const end = SCROLL_ENDS.find((e) => e === word);
  return end ? { kind: "end", end } : { kind: "to", target: where };
}

export const browserScroll: CliCommand = {
  path: ["browser", "scroll"],
  summary: "Scroll a browser tab's page or an element, or scroll an element into view",
  args: "<up|down|left|right|top|bottom|element>",
  details:
    "up, down, left and right go most of a view's worth, or --by pixels; top and bottom go\n" +
    "to the end. An element instead is scrolled into view. --within scrolls an element that\n" +
    `scrolls by itself, such as a list, instead of the page.\n${TARGET_DETAILS}`,
  flags: {
    by: { type: "number", value: "PX", description: "How far, in CSS pixels" },
    within: { type: "string", value: "ELEMENT", description: "Scroll this element" },
    wheel: {
      type: "boolean",
      description: "Turn the mouse wheel there instead, as a map or canvas takes it",
    },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    const [where] = exactArgs(positionals, "where") as [string];
    const scroll = scrollOf(where, flags.by as number | undefined, flags.wheel === true);
    const within = flags.within as string | undefined;
    if (scroll.kind === "to" && within !== undefined) {
      throw new CliUsageError("--within goes with a way or an end, not an element");
    }
    const page = await pageOf(ctx, flags, true);
    const done = await ctx.services.browser.scroll(page.tab.id, scroll, within);
    return output(done.text, acted(page, done));
  },
};

export const browserFill: CliCommand = {
  path: ["browser", "fill"],
  summary: "Replace the text of a field, or choose an option of a select",
  args: "<element> <text...>",
  details: `${TARGET_DETAILS}\n"" empties the field; "-" reads the text from standard input.`,
  flags: PAGE_FLAGS,
  async run(ctx, { positionals, flags }) {
    const [target, ...words] = positionals;
    if (target === undefined) throw new CliUsageError("missing <element>");
    const text = textOf(ctx, words, "text");
    const { workspace, tab } = await pageOf(ctx, flags, true);
    const done = await ctx.services.browser.fill(tab.id, target, text);
    return output(done.text, {
      tabId: tab.id,
      workspaceId: workspace.id,
      url: done.url,
      navigated: done.navigated,
    });
  },
};

export const browserType: CliCommand = {
  path: ["browser", "type"],
  summary: "Type text where the page's focus is, or into an element",
  args: "<text...>",
  details: `Adds to what is there; browser fill replaces it. "-" reads the text from standard input.\n${TARGET_DETAILS}`,
  flags: {
    into: { type: "string", value: "ELEMENT", description: "Focus this element first" },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    const text = textOf(ctx, positionals, "text");
    const { workspace, tab } = await pageOf(ctx, flags, true);
    const done = await ctx.services.browser.type(tab.id, text, flags.into as string | undefined);
    return output(done.text, {
      tabId: tab.id,
      workspaceId: workspace.id,
      url: done.url,
      navigated: done.navigated,
    });
  },
};

export const browserPress: CliCommand = {
  path: ["browser", "press"],
  summary: "Press keys in a browser tab, one after another",
  args: "<key...>",
  details: BROWSER_KEYS_HELP,
  flags: PAGE_FLAGS,
  async run(ctx, { positionals, flags }) {
    if (positionals.length === 0) throw new CliUsageError("missing <key>");
    const { workspace, tab } = await pageOf(ctx, flags, true);
    const done = await ctx.services.browser.press(tab.id, positionals);
    return output(done.text, {
      tabId: tab.id,
      workspaceId: workspace.id,
      url: done.url,
      navigated: done.navigated,
    });
  },
};

export const browserUpload: CliCommand = {
  path: ["browser", "upload"],
  summary: "Give a file input of a browser tab files, as choosing them does",
  args: "<element> <file...>",
  details:
    `${TARGET_DETAILS}\nFiles are from this directory, on this computer: the app's tabs read\n` +
    "files where the app runs, so a terminal on an SSH host or in WSL cannot give its own.\n" +
    'No file, as "", empties the input.',
  flags: PAGE_FLAGS,
  async run(ctx, { positionals, flags }) {
    const [target, ...inputs] = positionals;
    if (target === undefined) throw new CliUsageError("missing <element>");
    if (inputs.length === 0) throw new CliUsageError("missing <file>");
    const own = resolveWorkspace(ctx, undefined);
    if (own.location.kind !== "local") {
      throw new CliError(
        "upload takes files of the computer the app runs on, and this terminal is on another",
      );
    }
    const files = inputs.filter((f) => f !== "").map((f) => callerPath(ctx, f));
    const page = await pageOf(ctx, flags, true);
    const done = await ctx.services.browser.upload(page.tab.id, target, files);
    return output(done.text, { ...acted(page, done), files });
  },
};

export const browserDialog: CliCommand = {
  path: ["browser", "dialog"],
  summary: "Show the dialog a browser tab's page opened, or answer it",
  args: "[accept|dismiss|prompt] [text]",
  details:
    "An alert, a confirm, or a page asking before it is left holds the page up, and every\n" +
    "command on it, until it is answered: accept is OK, dismiss is Cancel. A click or a key\n" +
    "that opens one says so. The user sees it too and may answer it first. A page that asks\n" +
    "before it is left stays; accept then leaves it. Electron pages have no prompt(): give the\n" +
    "answer first with prompt TEXT, and the page's next prompt() returns it.",
  flags: PAGE_FLAGS,
  async run(ctx, { positionals, flags }) {
    if (positionals[0] === "prompt") {
      const text = textOf(ctx, positionals.slice(1), "text");
      const page = await pageOf(ctx, flags, true);
      await ctx.services.browser.answerPrompt(page.tab.id, text);
      return output(`The page's next prompt() returns ${JSON.stringify(text)}.`, {
        tabId: page.tab.id,
        workspaceId: page.workspace.id,
        prompt: text,
      });
    }
    if (positionals.length > 1) throw new CliUsageError(`unexpected argument "${positionals[1]}"`);
    const [answer] = positionals;
    if (answer !== undefined && answer !== "accept" && answer !== "dismiss") {
      throw new CliUsageError(`answer accept, dismiss or prompt, not "${answer}"`);
    }
    const page = await pageOf(ctx, flags, answer !== undefined);
    if (answer === undefined) {
      const dialog = await ctx.services.browser.dialog(page.tab.id);
      return output(dialog ? dialogText(dialog) : "The page shows no dialog.", {
        tabId: page.tab.id,
        workspaceId: page.workspace.id,
        dialog,
      });
    }
    const done = await ctx.services.browser.answerDialog(page.tab.id, answer === "accept");
    return output(done.text, acted(page, done));
  },
};
