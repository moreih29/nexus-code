import type { RpcParams } from "../../../../../packages/remote-protocol/src";
import type { CliChange, CliLayoutNode, CliTabInfo } from "../../../../shared/cli/ui";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { type CliContext, CliError, mayChange, resolveTab, resolveWorkspace } from "../context";
import {
  askPeerCli,
  changePeerCli,
  deviceFlag,
  peerWorkspace,
  requirePeerCli,
  resolveDevice,
} from "../remote";
import { workspaceTabs } from "./terminal-support";

export type Split = Extract<CliLayoutNode, { kind: "split" }>;

export interface GroupInfo {
  readonly id: string;
  readonly number: number;
  readonly tabIds: readonly string[];
  readonly shownTabId: string | null;
  readonly ancestors: readonly { readonly split: Split; readonly side: "first" | "second" }[];
}

interface Layout {
  readonly root: CliLayoutNode;
  readonly activeGroupId: string;
  readonly groups: readonly GroupInfo[];
  readonly tabs: readonly CliTabInfo[];
}

export function groupsOf(root: CliLayoutNode): GroupInfo[] {
  const groups: GroupInfo[] = [];
  const walk = (node: CliLayoutNode, ancestors: GroupInfo["ancestors"]) => {
    if (node.kind === "group") {
      groups.push({
        id: node.id,
        number: groups.length + 1,
        tabIds: node.tabIds,
        shownTabId: node.shownTabId,
        ancestors,
      });
      return;
    }
    walk(node.first, [...ancestors, { split: node, side: "first" }]);
    walk(node.second, [...ancestors, { split: node, side: "second" }]);
  };
  walk(root, []);
  return groups;
}

export async function layoutTarget(ctx: CliContext, flags: Record<string, unknown>) {
  const device = await resolveDevice(ctx, deviceFlag(flags));
  if (device) {
    requirePeerCli(ctx, device);
    const workspace = await peerWorkspace(ctx, device, flags.workspace);
    const layout = await askPeerCli(ctx, device, "layout.get", { workspaceId: workspace.id });
    return {
      workspace,
      layout: { ...layout, groups: groupsOf(layout.root) },
      write: (change: RpcParams<"layout.change">["change"], _approval: CliChange) =>
        changePeerCli(ctx, device, "layout.change", { workspaceId: workspace.id, change }),
    };
  }
  const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
  const layout = await layoutOf(ctx, workspace);
  const workspaceId = workspace.id;
  return {
    workspace,
    layout,
    async write(
      change: RpcParams<"layout.change">["change"],
      approval: CliChange,
    ): Promise<{ groupId?: string; closed?: number }> {
      await mayChange(ctx, workspace, approval);
      switch (change.op) {
        case "split":
          return ctx.services.ui("layout.split", {
            workspaceId,
            tabId: change.tabId,
            groupId: change.groupId,
            side: change.side,
          });
        case "move":
          return ctx.services.ui("tab.move", {
            workspaceId,
            tabId: change.tabId,
            groupId: change.groupId,
            ...(change.index === undefined ? {} : { index: change.index }),
          });
        case "ratios":
          return ctx.services.ui("layout.ratios", { workspaceId, ratios: change.ratios });
        case "close":
          return ctx.services.ui("group.close", {
            workspaceId,
            groupId: change.groupId,
            force: change.force,
          });
        case "focus":
          return ctx.services.ui("layout.focus", { workspaceId, groupId: change.groupId });
      }
    },
  };
}

async function layoutOf(ctx: CliContext, workspace: WorkspaceMeta): Promise<Layout> {
  const { root, activeGroupId } = await ctx.services.ui("layout.get", {
    workspaceId: workspace.id,
  });
  return {
    root,
    activeGroupId,
    groups: groupsOf(root),
    tabs: await workspaceTabs(ctx, workspace.id),
  };
}

export function resolveGroup(
  ctx: CliContext,
  workspace: { id: string; name: string },
  layout: Layout,
  selector: string,
): GroupInfo {
  const { groups } = layout;
  if (selector === ".") {
    const own =
      workspace.id === ctx.caller.workspaceId
        ? layout.tabs.find((t) => t.id === ctx.caller.tabId)
        : undefined;
    const id = own?.groupId ?? layout.activeGroupId;
    return groups.find((g) => g.id === id) ?? (groups[0] as GroupInfo);
  }
  if (/^\d+$/.test(selector)) {
    const group = groups[Number(selector) - 1];
    if (!group) {
      throw new CliError(`${workspace.name} has no group ${selector}; it has ${groups.length}`);
    }
    return group;
  }
  const lower = selector.toLowerCase();
  const byId = groups.filter(
    (g) => g.id === selector || (selector.length >= 4 && g.id.startsWith(lower)),
  );
  if (byId.length === 1) return byId[0] as GroupInfo;
  const tab = resolveTab(ctx, layout.tabs, selector, `group or tab in ${workspace.name}`);
  return groups.find((g) => g.id === tab.groupId) as GroupInfo;
}

export const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;

export function describeLayout(layout: Layout): string[] {
  const titles = new Map(layout.tabs.map((t) => [t.id, t.title]));
  const lines: string[] = [];
  const numbers = new Map(layout.groups.map((g) => [g.id, g.number]));
  const walk = (node: CliLayoutNode, depth: number) => {
    const pad = "  ".repeat(depth);
    if (node.kind === "group") {
      const tabs = node.tabIds
        .map((id) => `${id === node.shownTabId ? "*" : ""}${titles.get(id) ?? shortId(id)}`)
        .join(", ");
      const active = node.id === layout.activeGroupId ? ", active" : "";
      lines.push(
        `${pad}group ${numbers.get(node.id)} (${shortId(node.id)})${active}: ${tabs || "(empty)"}`,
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
  walk(layout.root, 0);
  return lines;
}
