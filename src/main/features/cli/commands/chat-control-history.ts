import type { ChatCommand } from "../../../../../packages/remote-protocol/src";
import type { CliPastSession } from "../../../../shared/cli/ui";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { remoteControlCommand, remoteControlOutput } from "../../chat/remote-control";
import { CliUsageError, exactArgs } from "../args";
import { type CliContext, CliError, resolveWorkspace } from "../context";
import { oneLine } from "../format";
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
import { mayExecute } from "../sandbox";
import { openerOf, senderOf } from "../sender";
import { chatAgentFlag, resolveChat, SEND_TIMEOUT_MS } from "./chat";
import { setRemoteControl } from "./chat-control-edit";
import { chatTarget, named, otherChat, when } from "./chat-control-support";
import { peerCliChat } from "./chat-remote-wait";
import { AGENT_NAMES } from "./chat-text";
import { WORKSPACE_FLAG } from "./flags";

const RUNS: Readonly<Record<ChatCommand["runs"], string>> = {
  command: "chat command",
  send: "chat send",
  settings: "chat set",
};

export const chatCommandsList: CliCommand = {
  path: ["chat", "commands"],
  summary: "List the slash commands nexus can run in a Claude or Codex tab",
  args: "<tab>",
  details:
    "The agent's own, which go to it as a message; the app's own that change the\n" +
    "conversation; the model and effort, which chat set sets. chat command runs the first two.",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    const device = await resolveDevice(ctx, deviceFlag(flags));
    const list = async () => {
      if (device) {
        const target = await peerCliChat(ctx, device, flags, selector);
        return {
          title: target.title,
          ref: target.json,
          ...(await askPeerCli(ctx, device, "chat.commands", target.ref)),
        };
      }
      const target = await chatTarget(ctx, flags, selector);
      return {
        title: named(target),
        ref: target.ref,
        ...(await ctx.services.ui("chat.commands", target.ref, SEND_TIMEOUT_MS)),
      };
    };
    const { title, ref, commands } = await list();
    const lines = commands.map((command) => {
      const args = command.args ? ` ${command.args}` : "";
      return `/${command.name}${args}  ${oneLine(command.description, 100)}  (${RUNS[command.runs]})`;
    });
    return output(lines.length > 0 ? lines.join("\n") : `${title} has no commands.`, {
      ...ref,
      commands,
    });
  },
};

export const chatCommandRun: CliCommand = {
  path: ["chat", "command"],
  summary: "Run a slash command in a Claude or Codex tab",
  args: "<tab> <command> [args...]",
  details:
    "As its composer runs it typed: <command> as chat commands lists it, with or without\n" +
    "its /. The agent's own go to it as a message; the app's own print what they said, and\n" +
    "the tab they opened. The model and effort are chat set's.",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, typed, ...words] = positionals;
    if (selector === undefined) throw new CliUsageError("missing <tab>");
    if (typed === undefined) throw new CliUsageError("missing <command>");
    const name = typed.replace(/^\//, "");
    const args = words.join(" ").trim();
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const target = await peerCliChat(ctx, device, flags, selector);
      const reply = await changePeerCli(ctx, device, "chat.command", {
        ...target.ref,
        name,
        ...(args ? { args } : {}),
      });
      if (reply.remoteControl)
        return remoteControlOutput(target.title, target.json, reply.remoteControl);
      return output(
        [
          `Ran /${name} in ${target.title}.`,
          reply.message,
          reply.tabId ? `It opened tab ${shortId(reply.tabId)}.` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        {
          ...target.json,
          command: name,
          ...(reply.message ? { message: reply.message } : {}),
          ...(reply.tabId ? { opened: reply.tabId } : {}),
        },
      );
    }
    const target = await otherChat(ctx, flags, selector);
    const lower = name.toLowerCase();
    if (target.tab.type === "claude" && remoteControlCommand(`/${name}`)) {
      return setRemoteControl(ctx, target);
    }
    const text = `/${name}${args ? ` ${args}` : ""}`;
    await mayExecute(
      ctx,
      target.workspace,
      {
        kind: "chatInput",
        detail: target.tab.title,
        body: text,
      },
      lower === "fork" || lower === "new" || lower === "clear" ? {} : { target: target.tab },
    );
    const { commands } = await ctx.services.ui("chat.commands", target.ref, SEND_TIMEOUT_MS);
    const command =
      commands.find((c) => c.name.toLowerCase() === lower) ??
      commands.find((c) => c.aliases?.some((alias) => alias.toLowerCase() === lower));
    if (!command) {
      throw new CliError(`${target.tab.title} has no command /${name}; chat commands lists them`);
    }
    if (command.runs === "settings") {
      throw new CliError(`/${name} is set with chat set --${command.sets ?? name}`);
    }
    if (command.runs === "send") {
      const from = await senderOf(ctx);
      await ctx.services.ui(
        "chat.send",
        { ...target.ref, text, ...(from ? { from: { ...from, waits: false } } : {}) },
        SEND_TIMEOUT_MS,
      );
      return output(`Sent ${text} to ${named(target)}.`, {
        ...target.ref,
        command: command.name,
        text,
      });
    }
    const { message, tabId } = await ctx.services.ui(
      "chat.command",
      { ...target.ref, name: command.name, ...(args ? { args } : {}) },
      SEND_TIMEOUT_MS,
    );
    const lines = [
      `Ran ${text} in ${named(target)}.`,
      ...(message ? [message] : []),
      ...(tabId ? [`It opened tab ${shortId(tabId)}.`] : []),
    ];
    return output(lines.join("\n"), {
      ...target.ref,
      command: command.name,
      ...(message ? { message } : {}),
      ...(tabId ? { opened: tabId } : {}),
    });
  },
};

export const AGENT_FLAG = {
  type: "string",
  value: "AGENT",
  description: "claude (default) or codex",
} as const;

function pastLine(
  session: Pick<
    CliPastSession,
    "title" | "at" | "sessionId" | "tabId" | "firstPrompt" | "gitBranch"
  > & { profile?: string },
  now: number,
): string {
  const title = oneLine(session.title || session.firstPrompt || "(untitled)", 80);
  const about = [
    when(session.at, now),
    session.profile && session.profile !== "default" ? `profile ${session.profile}` : "",
    session.gitBranch ? `on ${session.gitBranch}` : "",
    session.tabId ? `open in ${shortId(session.tabId)}` : "",
  ].filter(Boolean);
  return `${session.sessionId}  ${title}  (${about.join(", ")})`;
}

export const chatHistory: CliCommand = {
  path: ["chat", "history"],
  summary: "List the past Claude or Codex conversations of a workspace's folder",
  args: "[words...]",
  details:
    "Newest first, as a new tab's list of past conversations shows them: those whose title or\n" +
    "first prompt has every word given. chat resume goes on with one.",
  flags: {
    agent: AGENT_FLAG,
    limit: { type: "number", value: "N", description: "At most N (default 20)" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const agent = chatAgentFlag(flags.agent, "claude");
    const limit = (flags.limit as number | undefined) ?? 20;
    if (!Number.isInteger(limit) || limit < 1) {
      throw new CliUsageError("--limit takes a positive whole number");
    }
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) requirePeerCli(ctx, device);
    const workspace = device
      ? await peerWorkspace(ctx, device, flags.workspace)
      : resolveWorkspace(ctx, flags.workspace as string | undefined);
    const query = positionals.join(" ").trim();
    const params = { workspaceId: workspace.id, agent, ...(query ? { query } : {}), limit };
    const { sessions } = device
      ? await askPeerCli(ctx, device, "history.list", { ...params, limit: Math.min(limit, 200) })
      : await ctx.services.ui("chat.history", params);
    const now = ctx.services.clock.now();
    const text =
      sessions.length === 0
        ? `No past ${AGENT_NAMES[agent]} conversations${query ? ` with "${query}"` : ""} in ${workspace.name}.`
        : sessions.map((s) => pastLine(s, now)).join("\n");
    return output(
      text,
      {
        workspaceId: workspace.id,
        agent,
        sessions,
        ...(device ? { device: deviceRef(device) } : {}),
      },
      { records: sessions },
    );
  },
};

async function pastSession(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  agent: ChatAgent,
  id: string,
): Promise<CliPastSession> {
  const { sessions } = await ctx.services.ui("chat.history", { workspaceId: workspace.id, agent });
  const exact = sessions.find((s) => s.sessionId === id);
  if (exact) return exact;
  const found = sessions.filter((s) => s.sessionId.startsWith(id));
  if (found.length === 1) return found[0] as CliPastSession;
  throw new CliError(
    found.length === 0
      ? `no past ${AGENT_NAMES[agent]} conversation ${id} in ${workspace.name}; chat history lists them`
      : `${found.length} past conversations start with ${id}; give more of it`,
  );
}

export const chatResume: CliCommand = {
  path: ["chat", "resume"],
  summary: "Go on with a past Claude or Codex conversation",
  args: "<session>",
  details:
    "In a new tab behind what the window shows, or in --tab, one of the agent's with no\n" +
    "conversation yet; the tab that has it open already, if one does. <session> is its id, as\n" +
    "chat history lists it, or its start.",
  flags: {
    agent: AGENT_FLAG,
    tab: { type: "string", value: "TAB", description: "Go on with it in this empty tab" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [id] = exactArgs(positionals, "session") as [string];
    const agent = chatAgentFlag(flags.agent, "claude");
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      requirePeerCli(ctx, device);
      const workspace = await peerWorkspace(ctx, device, flags.workspace);
      const into =
        typeof flags.tab === "string"
          ? await peerCliChat(ctx, device, flags, flags.tab)
          : undefined;
      if (into && (into.ref.workspaceId !== workspace.id || into.peer.session.kind !== agent))
        throw new CliUsageError("--tab must name a tab of the selected agent in --workspace");
      const { tabId } = await changePeerCli(ctx, device, "chat.resume", {
        workspaceId: workspace.id,
        agent,
        sessionId: id,
        ...(into ? { tabId: into.ref.tabId } : {}),
      });
      return output(`Resumed ${id} in tab ${shortId(tabId)} on "${device.name}".`, {
        tabId,
        workspaceId: workspace.id,
        agent,
        device: deviceRef(device),
      });
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const session = await pastSession(ctx, workspace, agent, id);
    const into =
      typeof flags.tab === "string" ? await resolveChat(ctx, workspace, flags.tab) : undefined;
    if (into?.id === ctx.caller.tabId) throw new CliError("that is this tab");
    await mayExecute(ctx, workspace, { kind: "chatNew", detail: AGENT_NAMES[agent] });
    const openedBy = openerOf(await senderOf(ctx));
    ctx.signal?.throwIfAborted();
    const { tabId } = await ctx.services.ui(
      "chat.resume",
      {
        workspaceId: workspace.id,
        agent,
        sessionId: session.sessionId,
        ...(into ? { tabId: into.id, emptyOnly: true } : {}),
        ...(openedBy ? { openedBy } : {}),
      },
      SEND_TIMEOUT_MS,
    );
    const title = oneLine(session.title || session.firstPrompt || session.sessionId, 80);
    return output(`Went on with "${title}" in tab ${shortId(tabId)}.`, {
      tabId,
      workspaceId: workspace.id,
      agent,
      sessionId: session.sessionId,
    });
  },
};

export const chatFiles: CliCommand = {
  path: ["chat", "files"],
  summary: "List file suggestions for the chat composer's @ picker",
  args: "<tab> [query]",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, query = "", ...extra] = positionals;
    if (selector === undefined || extra.length) throw new CliUsageError("give <tab> [query]");
    if (query.length > 256) throw new CliUsageError("the query is at most 256 characters");
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const target = await peerCliChat(ctx, device, flags, selector);
      const { paths } = await askPeerCli(ctx, device, "chat.fileSuggestions", {
        ...target.ref,
        query,
      });
      return output(paths.join("\n"), { ...target.json, paths }, { records: paths });
    }
    const target = await chatTarget(ctx, flags, selector);
    const { paths } = await ctx.services.ui("chat.fileSuggestions", { ...target.ref, query });
    return output(paths.join("\n"), { ...target.ref, paths }, { records: paths });
  },
};
