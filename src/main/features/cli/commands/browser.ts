import { classifyUrl } from "../../../../shared/browser/url-classifier";
import type { CliBrowserAction } from "../../../../shared/cli/ui";
import { loopbackPort, portUrl } from "../../../../shared/pty/ports";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, exactArgs } from "../args";
import { LEAVE_ASKED } from "../browser/dialog";
import type { PageInfo } from "../browser/driver";
import {
  type CliContext,
  CliError,
  mayChange,
  pick,
  placementFor,
  resolveWorkspace,
} from "../context";
import { table } from "../format";
import { type CliCommand, output } from "../registry";
import {
  askPeerCli,
  changePeerCli,
  DEVICE_FLAG,
  deviceFlag,
  deviceRef,
  peerWorkspace,
  requirePeerCli,
  resolveDevice,
} from "../remote";
import { openerOf, senderOf } from "../sender";
import {
  browserTabs,
  HEADLESS_FLAG,
  isOwn,
  navigateTab,
  openerName,
  refuseHeadless,
  resolveBrowser,
  SIGNED_IN_FLAG,
} from "./browser-tabs";
import { BACKGROUND_FLAG, WORKSPACE_FLAG } from "./flags";
import { describePorts, forwardFailed, workspacePorts } from "./port";

const BARE_PATH_DETAILS =
  "A bare path such as /login is on the port the workspace's terminals listen on (nexus\n" +
  "port list), when there is just one; a file is file:///path. In an SSH workspace a\n" +
  "local address is the host's, opened here through its forward (nexus port forward).";

export const TAB_FLAG = {
  type: "string",
  value: "TAB",
  description:
    "The browser tab; by default this session's headless one, else the workspace's only one or the one shown",
} as const;

const browserList: CliCommand = {
  path: ["browser", "list"],
  summary: "List a workspace's browser tabs",
  details:
    "In JSON, shown means selected in its tab group. visible means the native page view\n" +
    "is attached and visible in its app window. bounds gives the native view rectangle\n" +
    "(x, y, width, height) in window coordinates, or null if there is no view. A headless\n" +
    "tab has no tab in the app; only the session that opened it drives it.",
  flags: { workspace: WORKSPACE_FLAG },
  async run(ctx, { flags }) {
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tabs = await browserTabs(ctx, workspace);
    const rows = tabs.map((t) => [
      shortId(t.id),
      t.title,
      t.url ?? "",
      t.headless
        ? `headless, ${isOwn(ctx, t) ? "this session's" : `opened by ${openerName(t)}`}`
        : t.shown
          ? "shown"
          : "",
    ]);
    return output(
      tabs.length
        ? table(["ID", "TITLE", "URL", ""], rows)
        : `${workspace.name} has no browser tab.`,
      tabs.map((t) => ({
        id: t.id,
        title: t.title,
        url: t.url,
        shown: t.shown,
        ...(t.headless ? { headless: true, own: isOwn(ctx, t), openedBy: t.openedBy } : {}),
        ...ctx.services.browser.viewState(t.id),
      })),
    );
  },
};

const browserOpen: CliCommand = {
  path: ["browser", "open"],
  summary: "Open a URL in a new browser tab",
  args: "<url>",
  details:
    "Takes a URL or an address such as localhost:3000. The tab opens beside this terminal\n" +
    `rather than over it. ${BARE_PATH_DETAILS}\n` +
    "--headless opens a tab that is not in the app's tab bar and shares no cookies or sign-in\n" +
    "with other tabs. It is this session's: browser commands here use it without --tab, other\n" +
    "sessions cannot drive it, and it closes with nexus browser close, when this session's tab\n" +
    "closes, or after an hour unused. Use it unless the user asks to see the page: it is not\n" +
    "shown, its sound is not played though nexus browser record still records it, and it never\n" +
    "changes the view the user is in. Without --headless, opening a tab from the agents view\n" +
    "switches the app to the workspace; --background opens it without that.\n" +
    "--signed-in lets a headless tab use the app browser's cookies and sign-in, which every\n" +
    "browser tab in every workspace shares. nexus browser show puts a headless tab in the tab bar.",
  flags: {
    workspace: WORKSPACE_FLAG,
    background: BACKGROUND_FLAG,
    headless: HEADLESS_FLAG,
    "signed-in": SIGNED_IN_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [given] = exactArgs(positionals, "url") as [string];
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const url = await urlFrom(ctx, workspace, given);
    await mayChange(ctx, workspace, { kind: "browserOpen", detail: url });
    if (flags["signed-in"] === true && flags.headless !== true) {
      throw new CliUsageError("--signed-in goes with --headless");
    }
    if (flags.headless === true) {
      if (flags.background === true) throw new CliUsageError("--headless has no tab to place");
      return openHeadless(
        ctx,
        workspace,
        await forwardedUrl(ctx, workspace, url),
        flags["signed-in"] === true,
      );
    }
    const opened = await ctx.services.ui("browser.open", {
      workspaceId: workspace.id,
      url: await forwardedUrl(ctx, workspace, url),
      placement: placementFor(ctx, workspace, flags.background === true),
    });
    const page = await ctx.services.browser.settle(opened.tabId);
    return output(
      `${loaded(page, opened.url)} in a new tab, ${shortId(opened.tabId)}.${unsettledLine(page)}`,
      {
        tabId: opened.tabId,
        workspaceId: workspace.id,
        url: page?.url ?? opened.url,
        ...unsettledField(page),
      },
    );
  },
};

async function openHeadless(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  url: string,
  signedIn: boolean,
) {
  const pages = ctx.services.agentBrowsers;
  if (!pages) throw new CliError("headless browser tabs are not available here");
  const classified = classifyUrl(url);
  if (classified.kind !== "navigate") {
    throw new CliError(
      classified.kind === "blocked"
        ? (classified.error ?? `cannot open ${url}`)
        : `not a URL: ${url}`,
    );
  }
  const { workspaceId, tabId } = ctx.caller;
  const opened = pages.open(
    workspace.id,
    { workspaceId, tabId },
    classified.url,
    openerOf(await senderOf(ctx)),
    signedIn,
  );
  const page = await ctx.services.browser.settle(opened);
  return output(
    `${loaded(page, classified.url)} in a new headless tab, ${shortId(opened)}.${unsettledLine(page)}`,
    {
      tabId: opened,
      workspaceId: workspace.id,
      headless: true,
      url: page?.url ?? classified.url,
      ...unsettledField(page),
    },
  );
}

async function urlFrom(ctx: CliContext, workspace: WorkspaceMeta, given: string): Promise<string> {
  const url = given.trim();
  if (!url.startsWith("/") || url.startsWith("//")) return url;
  return devServerUrl(ctx, workspace, url);
}

async function devServerUrl(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  path: string,
): Promise<string> {
  const ports = await workspacePorts(ctx, workspace);
  const [only] = ports;
  if (!only) {
    throw new CliError(
      `no program in ${workspace.name}'s terminals listens on a port; start its dev server, or give a URL such as localhost:3000${path}`,
    );
  }
  if (ports.length > 1) {
    throw new CliError(
      `${workspace.name}'s terminals listen on several ports, ${describePorts(ports)}; give one, as localhost:${only.port}${path}`,
    );
  }
  return `${portUrl(only.port)}${path}`;
}

async function forwardedUrl(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  url: string,
): Promise<string> {
  if (workspace.location.kind !== "ssh") return url;
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `http://${url}`;
  if (loopbackPort(full) === null) return url;
  return ctx.services.forwards.localUrl(workspace.id, full).catch(forwardFailed);
}

function loaded(page: PageInfo | null, asked: string): string {
  if (!page) return `Loading ${asked}`;
  const download = page.download;
  if (download) {
    return `Downloading ${download.url} (${download.type}) to ${download.file} rather than showing it`;
  }
  if (!page.url) return `Nothing loaded from ${asked}`;
  if (page.unsettled) return `Not done loading ${asked}; the tab is at ${page.url}`;
  return page.title ? `Loaded ${page.url} "${page.title}"` : `Loaded ${page.url}`;
}

function unsettledLine(page: PageInfo | null): string {
  return page?.unsettled ? `\n${page.unsettled}` : "";
}

function unsettledField(page: PageInfo | null): { unsettled?: string } {
  return page?.unsettled ? { unsettled: page.unsettled } : {};
}

const browserGoto: CliCommand = {
  path: ["browser", "goto"],
  summary: "Load a URL in a browser tab",
  args: "<url>",
  details: BARE_PATH_DETAILS,
  flags: { tab: TAB_FLAG, workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [given] = exactArgs(positionals, "url") as [string];
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveBrowser(ctx, workspace, flags.tab as string | undefined);
    const url = await urlFrom(ctx, workspace, given);
    await mayChange(ctx, workspace, { kind: "browserNavigate", detail: tab.title });
    const went = await navigateTab(
      ctx,
      workspace,
      tab,
      "goto",
      await forwardedUrl(ctx, workspace, url),
    );
    const page = await ctx.services.browser.settle(tab.id);
    return output(`${loaded(page, went.url ?? url)} in ${shortId(tab.id)}.${unsettledLine(page)}`, {
      tabId: tab.id,
      workspaceId: workspace.id,
      url: page?.url ?? went.url,
      ...unsettledField(page),
    });
  },
};

function historyCommand(action: Exclude<CliBrowserAction, "goto">, summary: string): CliCommand {
  return {
    path: ["browser", action],
    summary,
    flags: { tab: TAB_FLAG, workspace: WORKSPACE_FLAG },
    async run(ctx, { positionals, flags }) {
      exactArgs(positionals);
      const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
      const tab = await resolveBrowser(ctx, workspace, flags.tab as string | undefined);
      await mayChange(ctx, workspace, { kind: "browserNavigate", detail: tab.title });
      await navigateTab(ctx, workspace, tab, action);
      const page = await ctx.services.browser.settle(tab.id);
      const stayed = page?.unsettled === LEAVE_ASKED;
      const done = stayed
        ? { back: "Did not go back", forward: "Did not go forward", reload: "Did not reload" }
        : { back: "Went back", forward: "Went forward", reload: "Reloaded" };
      return output(
        `${done[action]} in ${shortId(tab.id)}${page ? `; at ${page.url}` : ""}.${unsettledLine(page)}`,
        {
          tabId: tab.id,
          workspaceId: workspace.id,
          ...(page ? { url: page.url } : {}),
          ...unsettledField(page),
        },
      );
    },
  };
}

const browserPermissions: CliCommand = {
  path: ["browser", "permissions"],
  summary: "Read global browser permissions and remembered decisions for a workspace",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) requirePeerCli(ctx, device);
    const workspace = device
      ? await peerWorkspace(ctx, device, flags.workspace)
      : resolveWorkspace(ctx, flags.workspace as string | undefined);
    const ref = { workspaceId: workspace.id };
    const result = device
      ? await askPeerCli(ctx, device, "browser.permissions", ref)
      : await ctx.services.ui("browser.permissions", ref);
    const text = table(
      ["SCOPE", "PERMISSION", "DECISION"],
      [
        ...Object.entries(result.global)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, allowed]) => ["global", key, allowed ? "on" : "off"]),
        ...result.sites.map(({ origin, permission, decision }) => [origin, permission, decision]),
      ],
    );
    return output(text || "No saved browser permission settings.", {
      ...ref,
      ...result,
      ...(device ? { device: deviceRef(device) } : {}),
    });
  },
};

const browserPermissionsRevoke: CliCommand = {
  path: ["browser", "permissions", "revoke"],
  summary: "Turn a global browser permission off, or forget a site's remembered allow",
  args: "<permission>",
  details:
    "With --global, turns off a permission every site has (its name in Settings › Browser\n" +
    "Permissions or nexus browser permissions). With --site ORIGIN, forgets that the site was\n" +
    "allowed it in the workspace, so it asks again. Only takes permissions away: granting\n" +
    "them, and forgetting a block, stay the user's.",
  flags: {
    global: { type: "boolean", description: "Turn the permission off for every site" },
    site: {
      type: "string",
      value: "ORIGIN",
      description: "The site, as nexus browser permissions shows it",
    },
    workspace: WORKSPACE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [permission] = exactArgs(positionals, "permission") as [string];
    const site = typeof flags.site === "string" ? flags.site.trim() : undefined;
    if ((flags.global === true) === (site !== undefined))
      throw new CliUsageError("give --global or --site ORIGIN");
    if (site === undefined) {
      if (flags.workspace !== undefined)
        throw new CliUsageError("--workspace goes with --site; global permissions are the app's");
      const { revoked } = await ctx.services.ui("browser.permissions.revoke", {
        scope: "global",
        permission,
      });
      return output(
        revoked.length
          ? `Turned off ${revoked.join(", ")} for every site.`
          : `${permission} was already off.`,
        { scope: "global", permission, revoked },
      );
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    await mayChange(ctx, workspace, {
      kind: "browserPermissionRevoke",
      detail: `${permission} · ${site}`,
    });
    const { revoked } = await ctx.services.ui("browser.permissions.revoke", {
      scope: "site",
      workspaceId: workspace.id,
      origin: site,
      permission,
    });
    return output(`Forgot that ${site} was allowed ${permission}.`, {
      scope: "site",
      workspaceId: workspace.id,
      origin: site,
      permission,
      revoked,
    });
  },
};

const browserClose: CliCommand = {
  path: ["browser", "close"],
  summary: "Close a browser tab",
  flags: { tab: TAB_FLAG, workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveBrowser(ctx, workspace, flags.tab as string | undefined);
    await mayChange(ctx, workspace, { kind: "tabClose", detail: tab.title });
    if (tab.headless) ctx.services.agentBrowsers?.close(tab.id);
    else
      await ctx.services.ui("tab.close", {
        workspaceId: workspace.id,
        tabId: tab.id,
        force: false,
      });
    return output(`Closed ${tab.title} (${shortId(tab.id)}).`, {
      tabId: tab.id,
      workspaceId: workspace.id,
    });
  },
};

const browserShow: CliCommand = {
  path: ["browser", "show"],
  summary: "Put a headless browser tab in the tab bar",
  details:
    "The page stays as it is and becomes a tab like any other: the user sees it, and every\n" +
    "session can drive it.",
  flags: { tab: TAB_FLAG, workspace: WORKSPACE_FLAG, background: BACKGROUND_FLAG },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveBrowser(ctx, workspace, flags.tab as string | undefined);
    await mayChange(ctx, workspace, { kind: "browserOpen", detail: tab.url ?? tab.title });
    if (!tab.headless) throw new CliError(`${shortId(tab.id)} is in the tab bar already`);
    await ctx.services.ui("browser.showHeadless", {
      workspaceId: workspace.id,
      tabId: tab.id,
      url: tab.url ?? "",
      placement: placementFor(ctx, workspace, flags.background === true),
    });
    return output(`${tab.title} (${shortId(tab.id)}) is a tab in the app now.`, {
      tabId: tab.id,
      workspaceId: workspace.id,
    });
  },
};

const browserDevtools: CliCommand = {
  path: ["browser", "devtools"],
  summary: "Toggle a browser tab's developer tools",
  args: "[tab]",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    if (positionals.length > 1) throw new CliUsageError("give at most one tab");
    const selector = positionals[0];
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      requirePeerCli(ctx, device);
      const workspace = await peerWorkspace(ctx, device, flags.workspace);
      const { tabs } = await askPeerCli(ctx, device, "layout.get", { workspaceId: workspace.id });
      const browsers = tabs.filter((tab) => tab.type === "browser");
      const tab =
        selector === undefined
          ? browsers.length === 1
            ? browsers[0]
            : undefined
          : pick(
              browsers,
              selector,
              (tab) => tab.id,
              (tab) => tab.title,
              "browser tab",
            );
      if (!tab) throw new CliError("give a browser tab from layout show");
      const ref = { workspaceId: workspace.id, tabId: tab.id };
      await changePeerCli(ctx, device, "browser.devtools", ref);
      return output(`Toggled developer tools for ${tab.title} on "${device.name}".`, {
        ...ref,
        device: deviceRef(device),
      });
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveBrowser(ctx, workspace, selector);
    refuseHeadless(tab, "developer tools");
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    await mayChange(ctx, workspace, {
      kind: "browserControl",
      detail: tab.title,
      body: "Toggle browser developer tools",
    });
    await ctx.services.ui("browser.devtools", ref);
    return output(`Toggled developer tools for ${tab.title}.`, ref);
  },
};

export const browserCommands: CliCommand[] = [
  browserList,
  browserPermissions,
  browserPermissionsRevoke,
  browserDevtools,
  browserOpen,
  browserClose,
  browserShow,
  browserGoto,
  historyCommand("back", "Go back in a browser tab"),
  historyCommand("forward", "Go forward in a browser tab"),
  historyCommand("reload", "Reload a browser tab"),
];
