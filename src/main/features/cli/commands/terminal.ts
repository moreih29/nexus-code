import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, exactArgs } from "../args";
import { CliError, placementFor, resolveWorkspace } from "../context";
import { table } from "../format";
import { KEY_NAMES_HELP, keySequence } from "../keys";
import { absolutePath } from "../paths";
import { type CliCommand, output } from "../registry";
import {
  askPeerCli,
  DEVICE_FLAG,
  deviceFlag,
  deviceRef,
  peerSessions,
  peerWorkspace,
  pickPeerWorkspace,
  requirePeerCli,
  resolveDevice,
} from "../remote";
import { mayExecute } from "../sandbox";
import { openerOf, senderOf } from "../sender";
import { type WaitTarget, waitOnTerminal } from "../wait";
import { WORKSPACE_FLAG } from "./flags";
import {
  newPeerTerminal,
  pressPeerKeys,
  readPeerTerminal,
  sendToPeerTerminal,
  waitOnPeer as waitOnPeerTerminal,
} from "./terminal-remote";
import { sessionList } from "./terminal-sessions";
import {
  checkTypable,
  IDLE_DETAILS,
  quietGiven,
  refuseWhileAsking,
  resolveTerminal,
  rowJson,
  scope,
  stateText,
  terminalRows,
  WAIT_FLAGS,
  waitOutput,
  waitTimes,
} from "./terminal-support";
import { tabClose, tabList, tabRevert, tabSave, tabShow, terminalReopen } from "./terminal-tabs";

const terminalList: CliCommand = {
  path: ["terminal", "list"],
  summary: "List terminals and what runs in them",
  flags: {
    workspace: WORKSPACE_FLAG,
    all: { type: "boolean", description: "List every workspace's terminals" },
    device: DEVICE_FLAG,
  },
  async run(ctx, { flags }) {
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      requirePeerCli(ctx, device);
      if (flags.all && flags.workspace) throw new CliUsageError("give --all or --workspace");
      const { sessions, workspaces } = await peerSessions(ctx, device, ctx.signal);
      const workspace =
        flags.workspace !== undefined
          ? pickPeerWorkspace(device, workspaces, flags.workspace as string)
          : undefined;
      const rows = sessions
        .filter(
          (session) =>
            session.kind === "terminal" && (!workspace || session.workspaceId === workspace.id),
        )
        .map((session) => ({
          ...session,
          workspace:
            workspaces.find((item) => item.id === session.workspaceId)?.name ?? session.workspaceId,
          device: deviceRef(device),
        }));
      return output(
        table(
          ["ID", "WORKSPACE", "TITLE", "STATE"],
          rows.map((row) => [shortId(row.tabId), row.workspace, row.title, row.state]),
        ) || "No terminals.",
        rows,
      );
    }
    const workspaces = scope(ctx, flags);
    const rows = await terminalRows(ctx, workspaces);
    const text = table(
      ["ID", ...(workspaces.length > 1 ? ["WORKSPACE"] : []), "TITLE", "STATE"],
      rows.map((r) => [
        shortId(r.tab.id),
        ...(workspaces.length > 1 ? [r.workspace.name] : []),
        r.tab.id === ctx.caller.tabId ? `${r.tab.title} (this terminal)` : r.tab.title,
        stateText(r),
      ]),
    );
    const none =
      workspaces.length === 1 ? `No terminals in ${workspaces[0]?.name}.` : "No terminals.";
    return output(
      text || none,
      rows.map((r) => rowJson(ctx, r)),
    );
  },
};

const terminalRead: CliCommand = {
  path: ["terminal", "read"],
  summary: "Print what a terminal shows, scrollback included",
  args: "[<tab>]",
  details: 'The tab defaults to this terminal (".").',
  flags: {
    workspace: WORKSPACE_FLAG,
    lines: { type: "number", value: "N", description: "How many of the last lines (default 100)" },
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const lines = (flags.lines as number | undefined) ?? 100;
    if (!Number.isInteger(lines) || lines < 1)
      throw new CliError("--lines takes a positive whole number", 2);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) return readPeerTerminal(ctx, device, flags, positionals[0], lines);
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveTerminal(ctx, workspace, positionals[0] ?? ".");
    const { text } = await ctx.services.ui("terminal.read", {
      workspaceId: workspace.id,
      tabId: tab.id,
      lines,
    });
    return output(text, { id: tab.id, workspaceId: workspace.id, text });
  },
};

const terminalNew: CliCommand = {
  path: ["terminal", "new"],
  summary: "Open a terminal, running a command if given",
  details: "It opens behind this terminal unless --show. Its id is printed for terminal send/read.",
  flags: {
    cwd: { type: "string", value: "DIR", description: "Start in DIR (default: this directory)" },
    command: {
      type: "string",
      value: "CMD",
      description: "Type CMD and Enter once the shell has started",
    },
    title: { type: "string", value: "TITLE", description: "Name the tab TITLE" },
    shell: {
      type: "string",
      value: "SHELL",
      description:
        'Run SHELL, by a name "terminal shells" lists (default: the one set; local workspaces only)',
    },
    show: { type: "boolean", description: "Show it, beside this terminal" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) return newPeerTerminal(ctx, device, flags);
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const shell = flags.shell as string | undefined;
    const { location } = workspace;
    if (shell !== undefined && location.kind !== "local") {
      const [kind, machine] =
        location.kind === "ssh" ? ["an SSH", location.host] : ["a WSL", location.distro];
      throw new CliError(
        `--shell is for local workspaces; ${workspace.name} is ${kind} workspace, whose terminals run ${machine}'s login shell`,
      );
    }
    const dir = flags.cwd as string | undefined;
    const cwd =
      dir !== undefined
        ? absolutePath(ctx, workspace, dir)
        : workspace.id === ctx.caller.workspaceId
          ? ctx.invocation.cwd
          : workspace.rootPath;
    const title = flags.title as string | undefined;
    const command = flags.command as string | undefined;
    await mayExecute(ctx, workspace, {
      kind: "terminalNew",
      ...(command ? { body: command } : {}),
    });
    const openedBy = openerOf(await senderOf(ctx));
    const { tabId } = await ctx.services.ui("terminal.open", {
      workspaceId: workspace.id,
      cwd,
      ...(title ? { title } : {}),
      ...(command ? { command } : {}),
      ...(shell !== undefined ? { shell } : {}),
      placement: placementFor(ctx, workspace, flags.show !== true),
      ...(openedBy ? { openedBy } : {}),
    });
    return output(`Opened terminal ${shortId(tabId)} in ${cwd}.`, {
      tabId,
      workspaceId: workspace.id,
      cwd,
    });
  },
};

const terminalShells: CliCommand = {
  path: ["terminal", "shells"],
  summary: "List the shells a terminal can run, for terminal new --shell",
  details:
    "The shells found on the computer NexusCode runs on and those added in Settings ›\n" +
    'Terminal, as the tab bar\'s "New terminal with" lists them. They are for local\n' +
    "workspaces only: an SSH or WSL workspace's terminals run the login shell of its machine.",
  flags: { device: DEVICE_FLAG, workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      requirePeerCli(ctx, device);
      const workspace = await peerWorkspace(ctx, device, flags.workspace);
      const { shells } = await askPeerCli(ctx, device, "terminal.shells", {
        workspaceId: workspace.id,
      });
      return output(
        table(
          ["NAME", "ID"],
          shells.map((shell) => [
            shell.isDefault ? `${shell.name} (default)` : shell.name,
            shell.id,
          ]),
        ),
        { device: deviceRef(device), shells },
      );
    }
    const { shells } = await ctx.services.ui("terminal.shells", {});
    const text = table(
      ["NAME", "ID", "PATH"],
      shells.map((s) => [s.isDefault ? `${s.name} (default)` : s.name, s.id, s.path]),
    );
    return output(text, { shells });
  },
};

const terminalSend: CliCommand = {
  path: ["terminal", "send"],
  summary: "Type text into a terminal, then Enter",
  args: "<tab> <text...>",
  details:
    'The text goes in as one paste, so an agent\'s prompt takes it whole. "-" reads it from\n' +
    "standard input. Refused for this terminal, and for a Claude Code waiting for the user\n" +
    "to allow a tool. --wait waits as terminal wait does and prints how it ended.",
  flags: {
    "no-enter": { type: "boolean", description: "Type the text without pressing Enter" },
    wait: { type: "boolean", description: "Then wait until the terminal is idle again" },
    ...WAIT_FLAGS,
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector, ...words] = positionals;
    if (selector === undefined) throw new CliUsageError("missing <tab>");
    const fromStdin = words.length === 1 && words[0] === "-";
    const text = fromStdin ? (ctx.invocation.stdin ?? "").replace(/\r?\n$/, "") : words.join(" ");
    const enter = flags["no-enter"] !== true;
    if (text === "" && !enter) throw new CliUsageError("nothing to send");
    const times = flags.wait === true ? waitTimes(flags) : null;
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      return sendToPeerTerminal(
        ctx,
        device,
        flags,
        selector,
        { text, enter },
        times && { timeoutMs: times.timeoutMs, ...quietGiven(flags, times) },
      );
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveTerminal(ctx, workspace, selector);
    checkTypable(ctx, workspace, tab);
    await mayExecute(ctx, workspace, {
      kind: "terminalInput",
      detail: tab.title,
      body: enter ? `${text}\n` : text,
    });
    refuseWhileAsking(ctx, workspace, tab);
    const startedAt = ctx.services.clock.now();
    await ctx.services.ui("terminal.input", {
      workspaceId: workspace.id,
      tabId: tab.id,
      text,
      mode: "paste",
      enter,
    });
    const sent = `Sent to ${tab.title} (${shortId(tab.id)}).`;
    const json = { tabId: tab.id, workspaceId: workspace.id, text, enter };
    if (!times) return output(sent, json);
    const result = await waitOnTerminal(ctx, workspace, tab, {
      target: { kind: "idle" },
      ...times,
      startedAt,
      afterInput: true,
    });
    return waitOutput(`${sent}\n${result.text}`, json, result);
  },
};

const terminalKey: CliCommand = {
  path: ["terminal", "key"],
  summary: "Press keys in a terminal, such as ctrl-c or down enter",
  args: "<tab> <key...>",
  details: KEY_NAMES_HELP,
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, ...keys] = positionals;
    if (selector === undefined) throw new CliUsageError("missing <tab>");
    if (keys.length === 0) throw new CliUsageError("missing <key>");
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) return pressPeerKeys(ctx, device, flags, selector, keys);
    const text = keys.map(keySequence).join("");
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveTerminal(ctx, workspace, selector);
    checkTypable(ctx, workspace, tab);
    await mayExecute(ctx, workspace, {
      kind: "terminalInput",
      detail: tab.title,
      body: keys.join(" "),
    });
    refuseWhileAsking(ctx, workspace, tab);
    await ctx.services.ui("terminal.input", {
      workspaceId: workspace.id,
      tabId: tab.id,
      text,
      mode: "keys",
      enter: false,
    });
    return output(`Pressed ${keys.join(" ")} in ${tab.title} (${shortId(tab.id)}).`, {
      tabId: tab.id,
      workspaceId: workspace.id,
      keys,
    });
  },
};

const terminalWait: CliCommand = {
  path: ["terminal", "wait"],
  summary: "Wait until a terminal is idle, has exited, or shows a pattern",
  args: "<tab>",
  details:
    `${IDLE_DETAILS}\n` +
    "--match looks at the screen as it is, already printed lines and typed commands included;\n" +
    'anchor the pattern, as in "^ready", when the command line itself would match.',
  flags: {
    exit: { type: "boolean", description: "Wait until it exits instead" },
    match: {
      type: "string",
      value: "REGEX",
      description: "Wait until one of its last 200 lines matches REGEX instead",
    },
    ...WAIT_FLAGS,
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    let target: WaitTarget = { kind: "idle" };
    if (flags.exit === true && flags.match !== undefined) {
      throw new CliUsageError("--exit and --match do not go together");
    }
    if (flags.exit === true) target = { kind: "exit" };
    if (flags.match !== undefined) {
      try {
        target = { kind: "match", pattern: new RegExp(flags.match as string) };
      } catch (error) {
        throw new CliUsageError(`--match: ${(error as Error).message}`);
      }
    }
    const times = waitTimes(flags);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const waitFor = {
        ...(target.kind === "exit" ? { exit: true } : {}),
        ...(target.kind === "match" ? { match: flags.match as string } : {}),
        ...quietGiven(flags, times),
      };
      return waitOnPeerTerminal(ctx, device, flags, selector, waitFor, times.timeoutMs);
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveTerminal(ctx, workspace, selector);
    if (tab.id === ctx.caller.tabId) {
      throw new CliError("that is this terminal; it cannot wait on itself");
    }
    const result = await waitOnTerminal(ctx, workspace, tab, {
      target,
      ...times,
      startedAt: ctx.services.clock.now(),
      afterInput: false,
    });
    return waitOutput(result.text, { tabId: tab.id, workspaceId: workspace.id }, result);
  },
};

export const terminalCommands: CliCommand[] = [
  tabList,
  tabShow,
  tabClose,
  tabSave,
  tabRevert,
  terminalList,
  terminalReopen,
  terminalRead,
  terminalNew,
  terminalShells,
  terminalSend,
  terminalKey,
  terminalWait,
  sessionList,
];
