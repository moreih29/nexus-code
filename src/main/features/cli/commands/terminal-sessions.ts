import type { CliChatInfo, CliTabInfo } from "../../../../shared/cli/ui";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { isAgentSession } from "../agent-state";
import { CliUsageError, type ParsedArgs } from "../args";
import { type CliContext, type CliDevice, resolveWorkspace } from "../context";
import { ago, oneLine, table } from "../format";
import { type CliCommand, type CliOutput, output } from "../registry";
import {
  DEVICE_FLAG,
  deviceFlag,
  listDevices,
  offline,
  peerSessions,
  pickPeerWorkspace,
  resolveDevice,
} from "../remote";
import { otherSessionsHint, peerSessionRows } from "./device";
import { WORKSPACE_FLAG } from "./flags";
import { rowJson, taskJson, terminalRows, workspaceTabs } from "./terminal-support";
import { orderedWorkspaces } from "./workspace-list";

interface ChatRow {
  readonly workspace: WorkspaceMeta;
  readonly tab: CliTabInfo;
  readonly info: CliChatInfo;
}

async function chatRows(ctx: CliContext, workspaces: readonly WorkspaceMeta[]): Promise<ChatRow[]> {
  const rows: ChatRow[] = [];
  for (const workspace of workspaces) {
    for (const tab of await workspaceTabs(ctx, workspace.id)) {
      if (tab.type !== "claude" && tab.type !== "codex") continue;
      const info = await ctx.services.ui("chat.state", {
        workspaceId: workspace.id,
        tabId: tab.id,
        peek: true,
      });
      rows.push({ workspace, tab, info });
    }
  }
  return rows;
}

export const sessionList: CliCommand = {
  path: ["session", "list"],
  summary: "List the agent sessions (Claude Code, Codex, ...) in every workspace",
  details:
    "Claude Code in a terminal reports its state through the app's hooks. Other agents in\n" +
    "terminals are told by their title and the notifications they raise; their state is busy\n" +
    "while they print and quiet after. The app's Claude and Codex tabs (AGENT claude-tab or\n" +
    "codex-tab) are working, asking (the user), idle or error; chat read/send/wait reach them.\n" +
    "Such a tab's AGENT names its profile when its agent has more than one; its STATE, the\n" +
    "goal it works toward (/goal) and how that stands.\n" +
    "LAST is cut to a line; --json and --jsonl carry it whole, with a task's branch.\n" +
    'To follow the changes as they come, see "nexus events".',
  flags: {
    workspace: { ...WORKSPACE_FLAG, description: "Only this workspace (id, id prefix or name)" },
    device: {
      ...DEVICE_FLAG,
      description:
        "Another computer's sessions (id, id prefix or name), or \"all\" for every one's",
    },
  },
  async run(ctx, { flags }) {
    const device = deviceFlag(flags);
    if (device !== undefined) return deviceSessionList(ctx, device, flags);
    const workspaces =
      flags.workspace === undefined
        ? orderedWorkspaces(ctx.services.listWorkspaces())
        : [resolveWorkspace(ctx, flags.workspace as string)];
    const sessions = await localSessions(ctx, workspaces);
    const text = table(
      SESSION_HEADER,
      sessions.map((s) => s.cells),
    );
    const hint =
      flags.json === true || flags.jsonl === true || flags.workspace !== undefined
        ? ""
        : await otherSessionsHint(ctx);
    return output(
      [text || "No agent sessions.", hint].filter(Boolean).join("\n"),
      sessions.map((s) => s.json),
    );
  },
};

const SESSION_HEADER = ["ID", "WORKSPACE", "TITLE", "AGENT", "STATE", "SINCE", "LAST"];

async function deviceSessionList(
  ctx: CliContext,
  selector: string,
  flags: ParsedArgs["flags"],
): Promise<CliOutput> {
  const all = selector === "all";
  if (all && flags.workspace !== undefined) {
    throw new CliUsageError("--workspace takes one computer's workspace: give --device NAME");
  }
  const listed = all ? await listDevices(ctx) : [(await resolveDevice(ctx, selector)) as CliDevice];
  const named = listed[0] as CliDevice;
  if (!all && !named.online) throw offline(named, ctx.services.clock.now());
  const devices = listed.filter((d) => !d.self && d.online);
  const away = listed.filter((d) => !d.self && !d.online).length;
  const self = listed.find((d) => d.self);
  const local = all
    ? (await localSessions(ctx, orderedWorkspaces(ctx.services.listWorkspaces()))).map((s) => ({
        cells: [
          s.cells[0] as string,
          oneLine(self?.name ?? "this computer", 20),
          ...s.cells.slice(1),
        ],
        json: s.json,
      }))
    : [];
  const peers = await peerSessionRows(ctx, devices);
  if (away > 0) {
    peers.notes.push(`${away} other computer${away === 1 ? "" : "s"} offline: nexus device list`);
  }
  let rows = peers.rows;
  if (!all && flags.workspace !== undefined) {
    const device = devices[0] as CliDevice;
    const { workspaces } = await peerSessions(ctx, device);
    const workspace = pickPeerWorkspace(device, workspaces, flags.workspace as string);
    rows = rows.filter((r) => (r.json as { workspaceId: string }).workspaceId === workspace.id);
  }
  const sessions = [...local, ...rows];
  const text = table(
    ["ID", "DEVICE", ...SESSION_HEADER.slice(1)],
    sessions.map((s) => s.cells),
  );
  return output(
    [text || "No agent sessions.", ...peers.notes].join("\n"),
    sessions.map((s) => s.json),
  );
}

async function localSessions(
  ctx: CliContext,
  workspaces: readonly WorkspaceMeta[],
): Promise<Array<{ workspace: WorkspaceMeta; cells: string[]; json: object }>> {
  const now = Date.now();
  const you = (tab: CliTabInfo, state: string) =>
    tab.id === ctx.caller.tabId ? `${state} (you)` : state;
  const sessions: Array<{ workspace: WorkspaceMeta; cells: string[]; json: object }> = [
    ...(await terminalRows(ctx, workspaces))
      .filter((r) => isAgentSession(r.state))
      .map((r) => ({
        workspace: r.workspace,
        cells: [
          shortId(r.tab.id),
          r.workspace.name,
          oneLine(r.tab.title, 30),
          r.state.agent ?? "?",
          you(r.tab, r.state.state),
          r.state.since ? ago(r.state.since, now) : "",
          r.state.message ? oneLine(r.state.message, 60) : "",
        ],
        json: { ...rowJson(ctx, r), ...(r.tab.openedBy ? { openedBy: r.tab.openedBy } : {}) },
      })),
    ...(await chatRows(ctx, workspaces)).map((c) => ({
      workspace: c.workspace,
      cells: [
        shortId(c.tab.id),
        c.workspace.name,
        oneLine(c.tab.title, 30),
        `${c.info.agent}-tab${c.info.profile ? ` (${oneLine(c.info.profile, 20)})` : ""}`,
        `${you(c.tab, c.info.state)}${c.info.goal ? ` · goal ${c.info.goal.status}` : ""}`,
        c.info.since ? ago(c.info.since, now) : "",
        c.info.message ? oneLine(c.info.message, 60) : "",
      ],
      json: {
        id: c.tab.id,
        workspaceId: c.workspace.id,
        workspace: c.workspace.name,
        ...taskJson(c.workspace),
        title: c.tab.title,
        current: c.tab.id === ctx.caller.tabId,
        tab: c.tab.type,
        agent: c.info.agent,
        state: c.info.state,
        ...(c.info.message ? { message: c.info.message } : {}),
        ...(c.info.since !== undefined ? { since: c.info.since } : {}),
        ...(c.info.profile ? { profile: c.info.profile } : {}),
        ...(c.info.goal ? { goal: c.info.goal } : {}),
        ...(c.tab.openedBy ? { openedBy: c.tab.openedBy } : {}),
      },
    })),
  ];
  const order = (s: (typeof sessions)[number]) => workspaces.indexOf(s.workspace);
  sessions.sort((a, b) => order(a) - order(b));
  return sessions;
}
