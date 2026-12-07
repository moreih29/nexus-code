import type { RpcParams, RpcResult } from "../../../../../packages/remote-protocol/src";
import type {
  CliAgentGrouping,
  CliAgentView,
  CliLayoutNode,
  CliView,
  CliViewAgent,
  CliViewHeldTab,
} from "../../../../shared/cli/ui";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, exactArgs } from "../args";
import { type CliContext, type CliDevice, CliError, pick, resolveWorkspace } from "../context";
import {
  askPeerCli,
  changePeerCli,
  deviceFlag,
  deviceRef,
  peerSessions,
  pickPeerWorkspace,
  requirePeerCli,
  resolveDevice,
  resolvePeerTab,
} from "../remote";
import { type GroupInfo, groupsOf } from "./layout-support";
import { resolveAnyTab } from "./terminal-support";

const VIEW_TAB_TYPES = new Set(["claude", "codex", "terminal"]);

export const VIEWS: Record<string, CliView> = {
  agents: "agents",
  agent: "agents",
  workspaces: "workspaces",
  workspace: "workspaces",
};

export const GROUPINGS: Record<string, CliAgentGrouping> = {
  status: "status",
  state: "status",
  workspace: "workspace",
  workspaces: "workspace",
};

export function ownValue<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

export const GROUPING_NAME: Record<CliAgentGrouping, string> = {
  status: "by status (needs you, running, new result, idle, ended)",
  workspace: "by workspace",
};

export const PANEL_HELP =
  'A panel is its number in "nexus view layout", its id, "." for the panel holding this\n' +
  "terminal (else the active one), or a session it holds.";

export const SESSION_HELP =
  "A session is a Claude or Codex tab or a terminal, named as a tab is: among those the\n" +
  "agent view holds, then among the tabs of this terminal's workspace (or --workspace).\n" +
  "Use --key instead of a session to name a held tab by its full key from view layout --json.";

export const KEY_FLAG = {
  type: "string",
  value: "KEY",
  description: "The full key of a tab held in the agent view",
} as const;

export interface View extends CliAgentView {
  readonly panels: readonly GroupInfo[];
  readonly device?: CliDevice;
}

export async function viewOf(ctx: CliContext, flags: Record<string, unknown> = {}): Promise<View> {
  const device = await resolveDevice(ctx, deviceFlag(flags));
  const view = device
    ? await askPeerCli(ctx, device, "agentView.get", {})
    : await ctx.services.ui("agentView.get", {});
  return { ...view, panels: groupsOf(view.root), ...(device ? { device } : {}) };
}

export async function writeView(
  ctx: CliContext,
  flags: Record<string, unknown>,
  device: CliDevice | null | undefined,
  change: RpcParams<"agentView.change">["change"],
  workspaceId?: string,
): Promise<RpcResult<"agentView.change">> {
  if (device) {
    requirePeerCli(ctx, device);
    const selector = typeof flags.workspace === "string" ? flags.workspace : undefined;
    let target = workspaceId;
    if (!target || selector !== undefined) {
      const { workspaces } = await peerSessions(ctx, device, ctx.signal);
      target =
        selector !== undefined
          ? pickPeerWorkspace(device, workspaces, selector).id
          : workspaces[0]?.id;
    }
    if (!target) throw new CliError(`no workspace on "${device.name}"`);
    return changePeerCli(ctx, device, "agentView.change", { workspaceId: target, change });
  }
  switch (change.op) {
    case "show":
      return ctx.services.ui("agentView.show", { view: change.view });
    case "group":
      return ctx.services.ui("agentView.group", { grouping: change.grouping });
    case "place": {
      const { op: _, tab, ...placement } = change;
      return ctx.services.ui("agentView.place", { ...tab, ...placement });
    }
    case "remove":
      return ctx.services.ui("agentView.remove", change.tab);
    case "openFile":
      throw new CliError("use a workspace path to open a file");
    case "close":
      return ctx.services.ui("agentView.close", { panelId: change.panelId });
    case "focus":
      return ctx.services.ui("agentView.focus", { panelId: change.panelId });
    case "ratios":
      return ctx.services.ui("agentView.ratios", { ratios: change.ratios });
  }
}

export interface Session {
  readonly workspaceId: string;
  readonly tabId: string;
  readonly title: string;
  readonly type: string;
}

const keyOf = (s: { workspaceId: string; tabId: string }) => `${s.workspaceId}:${s.tabId}`;

export function named<T>(
  items: readonly T[],
  selector: string,
  id: (item: T) => string,
  name: (item: T) => string,
): T[] {
  const exact = items.filter((item) => id(item) === selector);
  if (exact.length > 0) return exact;
  const lower = selector.toLowerCase();
  const byPrefix = selector.length >= 4 ? items.filter((item) => id(item).startsWith(lower)) : [];
  if (byPrefix.length > 0) return byPrefix;
  return items.filter((item) => name(item).toLowerCase() === lower);
}

async function resolveSession(
  ctx: CliContext,
  view: View,
  selector: string,
  workspaceFlag: string | undefined,
): Promise<Session> {
  if (view.device) {
    const session = await resolvePeerTab(ctx, view.device, workspaceFlag, selector);
    return {
      workspaceId: session.workspace.id,
      tabId: session.session.tabId,
      title: session.session.title,
      type: session.session.kind,
    };
  }
  const workspace = workspaceFlag === undefined ? undefined : resolveWorkspace(ctx, workspaceFlag);
  if (selector === ".") {
    const own = resolveWorkspace(ctx, undefined);
    return sessionOf(await resolveAnyTab(ctx, own, "."), own.id);
  }
  const held = view.agents.filter((a) => !workspace || a.workspaceId === workspace.id);
  const found = named(
    held,
    selector,
    (a) => a.tabId,
    (a) => a.title,
  );
  if (found.length === 1) return found[0] as CliViewAgent;
  if (found.length > 1) {
    return pick(
      found,
      selector,
      (a) => a.tabId,
      (a) => a.title,
      "session in the agent view",
    );
  }
  const target = workspace ?? resolveWorkspace(ctx, undefined);
  return sessionOf(await resolveAnyTab(ctx, target, selector), target.id);
}

function sessionOf(tab: { id: string; title: string; type: string }, workspaceId: string): Session {
  if (!VIEW_TAB_TYPES.has(tab.type)) {
    throw new CliError(
      `the agent view shows Claude and Codex tabs and terminals, and ${tab.title} is none of them`,
    );
  }
  return { workspaceId, tabId: tab.id, title: tab.title, type: tab.type };
}

export function tabArgs(
  positionals: readonly string[],
  flags: Record<string, unknown>,
  ...rest: string[]
) {
  if (typeof flags.key === "string") {
    if (flags.workspace !== undefined && !flags.device)
      throw new CliUsageError("--key already names the workspace");
    return [flags.key, ...exactArgs(positionals, ...rest)] as [string, ...string[]];
  }
  return exactArgs(positionals, "session", ...rest) as [string, ...string[]];
}

export async function viewTarget(
  ctx: CliContext,
  view: View,
  selector: string,
  flags: Record<string, unknown>,
) {
  if (flags.key !== undefined) {
    const tab = [...view.agents, ...view.held].find((tab) => tab.key === selector);
    if (!tab) throw new CliError("no held tab with that key; see nexus view layout --json");
    return {
      key: tab.key,
      title: tab.title,
      ref: { key: tab.key },
      json: { key: tab.key, workspaceId: tab.workspaceId },
    };
  }
  const { workspaceId, tabId, title } = await resolveSession(
    ctx,
    view,
    selector,
    flags.workspace as string | undefined,
  );
  return {
    key: keyOf({ workspaceId, tabId }),
    title,
    ref: { workspaceId, tabId },
    json: { workspaceId, tabId },
  };
}

export function resolvePanel(ctx: CliContext, view: View, selector: string): GroupInfo {
  const { panels } = view;
  if (selector === ".") {
    const own = view.device
      ? ""
      : keyOf({ workspaceId: ctx.caller.workspaceId, tabId: ctx.caller.tabId });
    return (
      panels.find((p) => p.tabIds.includes(own)) ??
      panels.find((p) => p.id === view.activePanelId) ??
      (panels[0] as GroupInfo)
    );
  }
  if (/^\d+$/.test(selector)) {
    const panel = panels[Number(selector) - 1];
    if (!panel) {
      throw new CliError(`the agent view has no panel ${selector}; it has ${panels.length}`);
    }
    return panel;
  }
  const lower = selector.toLowerCase();
  const byId = panels.filter(
    (p) => p.id === selector || (selector.length >= 4 && p.id.startsWith(lower)),
  );
  if (byId.length === 1) return byId[0] as GroupInfo;
  const agent = pick(
    view.agents,
    selector,
    (a) => a.tabId,
    (a) => a.title,
    "panel or session in the agent view",
  );
  return panels.find((p) => p.tabIds.includes(agent.key)) as GroupInfo;
}

export const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;

export const VIEW_NAME: Record<CliView, string> = {
  agents: "the agent view",
  workspaces: "the workspaces",
};

type ViewTabs = ReadonlyMap<string, CliViewAgent | CliViewHeldTab>;

export function describeView(ctx: CliContext, view: View, tabs: ViewTabs): string[] {
  const workspaces = new Map(ctx.services.listWorkspaces().map((w) => [w.id, w.name]));
  const numbers = new Map(view.panels.map((p) => [p.id, p.number]));
  const lines = [
    `shown: ${VIEW_NAME[view.view]}${view.view === "agents" ? "" : " (the agent view is hidden)"}`,
  ];
  const walk = (node: CliLayoutNode, depth: number) => {
    const pad = "  ".repeat(depth);
    if (node.kind === "group") {
      const labels = node.tabIds
        .map((key) => {
          const tab = tabs.get(key);
          const selected = key === node.shownTabId ? "*" : "";
          if (!tab) return `${selected}${shortId(key.split(":")[1] ?? key)}`;
          const source =
            "device" in tab
              ? tab.device
              : (workspaces.get(tab.workspaceId) ?? shortId(tab.workspaceId));
          return `${selected}${tab.title} [${source}]`;
        })
        .join(", ");
      const active = node.id === view.activePanelId ? ", active" : "";
      lines.push(
        `${pad}panel ${numbers.get(node.id)} (${shortId(node.id)})${active}: ${labels || "(empty)"}`,
      );
      return;
    }
    const how =
      node.direction === "columns"
        ? `side by side, ${percent(node.ratio)} | ${percent(1 - node.ratio)}`
        : `one above the other, ${percent(node.ratio)} / ${percent(1 - node.ratio)}`;
    lines.push(`${pad}${how}`);
    walk(node.first, depth + 1);
    walk(node.second, depth + 1);
  };
  walk(view.root, 0);
  return lines;
}

export function viewJson(view: View, tabs: ViewTabs) {
  return {
    view: view.view,
    ...(view.device ? { device: deviceRef(view.device) } : {}),
    activePanelId: view.activePanelId,
    root: view.root,
    panels: view.panels.map((p) => ({
      number: p.number,
      id: p.id,
      sessions: p.tabIds.map((key) => {
        const tab = tabs.get(key);
        if (!tab) return { key };
        if ("kind" in tab) return tab;
        return { workspaceId: tab.workspaceId, tabId: tab.tabId, title: tab.title };
      }),
      shownTabId: p.shownTabId?.split(":")[1] ?? null,
      shownTabKey: p.shownTabId ?? null,
    })),
  };
}
