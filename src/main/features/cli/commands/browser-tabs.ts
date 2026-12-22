import type { CliBrowserAction, CliTabInfo } from "../../../../shared/cli/ui";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { type CliContext, CliError, resolveTab } from "../context";
import { workspaceTabs } from "./terminal-support";

export const HEADLESS_FLAG = {
  type: "boolean",
  description: "Open it with no tab in the app, for this session alone to drive",
} as const;

export const SIGNED_IN_FLAG = {
  type: "boolean",
  description: "With --headless, share the app browser's cookies and sign-in",
} as const;

function headlessTabs(ctx: CliContext, workspace: WorkspaceMeta): CliTabInfo[] {
  return (ctx.services.agentBrowsers?.list(workspace.id) ?? []).map((page) => ({
    id: page.id,
    type: "browser",
    title: page.title || page.url || "headless",
    groupId: "",
    shown: false,
    url: page.url,
    headless: true,
    openedBy: page.openedBy ?? { kind: "terminal", ...page.owner },
  }));
}

export async function browserTabs(
  ctx: CliContext,
  workspace: WorkspaceMeta,
): Promise<CliTabInfo[]> {
  const shown = (await workspaceTabs(ctx, workspace.id)).filter((t) => t.type === "browser");
  const inTabBar = new Set(shown.map((t) => t.id));
  return [...shown, ...headlessTabs(ctx, workspace).filter((t) => !inTabBar.has(t.id))];
}

export function isOwn(ctx: CliContext, tab: CliTabInfo): boolean {
  if (!tab.headless) return false;
  const owner = ctx.services.agentBrowsers?.list().find((page) => page.id === tab.id)?.owner;
  return owner?.workspaceId === ctx.caller.workspaceId && owner.tabId === ctx.caller.tabId;
}

function openedByPage(ctx: CliContext, tab: CliTabInfo): boolean {
  return (
    ctx.services.agentBrowsers?.list().find((page) => page.id === tab.id)?.openedFrom !== undefined
  );
}

export function openerName(tab: CliTabInfo): string {
  const opener = tab.openedBy;
  const id = opener?.tabId ? shortId(opener.tabId) : "";
  if (opener?.name) return id ? `"${opener.name}" (${id})` : `"${opener.name}"`;
  return id || "another session";
}

function listed(tabs: readonly CliTabInfo[]): string {
  return tabs.map((t) => `${shortId(t.id)} ${t.url ?? t.title}`).join(", ");
}

export async function resolveBrowser(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  selector: string | undefined,
): Promise<CliTabInfo> {
  const tabs = await browserTabs(ctx, workspace);
  if (selector !== undefined) {
    const tab = resolveTab(ctx, tabs, selector, `browser tab in ${workspace.name}`);
    if (tab.headless && !isOwn(ctx, tab)) {
      throw new CliError(
        `${shortId(tab.id)} is a headless tab that ${openerName(tab)} opened, and only that session drives it; open one with "nexus browser open --headless"`,
      );
    }
    ctx.services.agentBrowsers?.used(tab.id);
    return tab;
  }
  const own = tabs.filter((t) => isOwn(ctx, t) && !openedByPage(ctx, t));
  if (own.length === 1) {
    ctx.services.agentBrowsers?.used((own[0] as CliTabInfo).id);
    return own[0] as CliTabInfo;
  }
  if (own.length > 1) {
    throw new CliError(
      `this session has several headless browser tabs; pick one with --tab: ${listed(own)}`,
    );
  }
  const seen = tabs.filter((t) => !t.headless);
  if (seen.length === 0) {
    throw new CliError(`${workspace.name} has no browser tab; open one with "nexus browser open"`);
  }
  if (seen.length === 1) return seen[0] as CliTabInfo;
  const shown = seen.filter((t) => t.shown);
  if (shown.length === 1) return shown[0] as CliTabInfo;
  throw new CliError(
    `${workspace.name} has several browser tabs; pick one with --tab: ${listed(seen)}`,
  );
}

export async function navigateTab(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  tab: CliTabInfo,
  action: CliBrowserAction,
  url?: string,
): Promise<{ url?: string }> {
  if (!tab.headless) {
    return ctx.services.ui("browser.navigate", {
      workspaceId: workspace.id,
      tabId: tab.id,
      action,
      ...(url === undefined ? {} : { url }),
    });
  }
  ctx.services.agentBrowsers?.navigate(tab.id, action, url);
  return url === undefined ? {} : { url };
}

export function refuseHeadless(tab: CliTabInfo, what: string): void {
  if (tab.headless) {
    throw new CliError(`${shortId(tab.id)} is a headless tab, which has no ${what}`);
  }
}
