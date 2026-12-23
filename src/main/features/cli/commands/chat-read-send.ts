import { MAX_ATTACHMENTS } from "../../../../../packages/remote-protocol/src";
import type { CliTabInfo } from "../../../../shared/cli/ui";
import { shortId } from "../../../../shared/util/short-id";
import {
  applyRemoteControl,
  remoteControlCommand,
  remoteControlOutput,
} from "../../chat/remote-control";
import { CliUsageError, exactArgs } from "../args";
import { CliError, resolveWorkspace } from "../context";
import { type CliCommand, output } from "../registry";
import { DEVICE_FLAG, deviceFlag, requirePeerCli, resolveDevice } from "../remote";
import { chatInputTarget, mayExecute } from "../sandbox";
import { senderOf } from "../sender";
import {
  ATTACH_FLAGS,
  attachedLabel,
  attachedOf,
  checkPeerAttached,
  filesFlag,
  imageFlag,
} from "./chat-attach";
import { readChat } from "./chat-new-set";
import { readPeerChat } from "./chat-remote";
import { peerChatTool, sendToPeer, waitOnPeer } from "./chat-remote-wait";
import {
  chatAboutText,
  chatTranscript,
  cut,
  infoJson,
  MAX_CHARS_FLAG,
  maxCharsFlag,
  resolveChat,
  TIMEOUT_FLAG,
  waitOnChat,
  waitOnChats,
  waitOutput,
  waitTimeout,
} from "./chat-shared";
import { AGENT_NAMES, chatStateText, ranText } from "./chat-text";
import { WORKSPACE_FLAG } from "./flags";

export const chatRead: CliCommand = {
  path: ["chat", "read"],
  summary: "Print a Claude or Codex tab's messages, and where it stands",
  args: "<tab>",
  details:
    "What the user and the agent said, the tools the agent ran, and what the app noted, each\n" +
    "with its place (#i), then the tab's state: working, asking (the user), idle or error. The\n" +
    "last 20 by default. --since I reads on after #I, so a loop follows a tab without reading\n" +
    "anything twice; a conversation cleared or rewound since, ending before #I, is read from\n" +
    "its start and says so. A tool call's input and output whole: nexus chat tool <tab> <i>.\n" +
    "--jsonl prints a record a line: the messages (each with role and i), then the state.",
  flags: {
    messages: {
      type: "number",
      value: "N",
      description: "Only the last N (default 20, or all with --since)",
    },
    answer: {
      type: "number",
      value: "N",
      description: "Print only the answer at the displayed message number #N",
    },
    since: { type: "number", value: "I", description: "Only those after message #I" },
    all: { type: "boolean", description: "The whole conversation" },
    subagents: { type: "boolean", description: "Subagents' tool calls too" },
    "max-chars": MAX_CHARS_FLAG,
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    if (flags.answer !== undefined) {
      const index = Number(flags.answer);
      if (!Number.isSafeInteger(index) || index < 0)
        throw new CliUsageError("--answer takes the displayed # of an answer");
      if (
        flags.device !== undefined ||
        flags.since !== undefined ||
        flags.messages !== undefined ||
        flags.all === true
      )
        throw new CliUsageError(
          "--answer reads one local answer; omit --device, --since, --messages and --all",
        );
      const found = await readChat(
        ctx,
        flags,
        selector,
        undefined,
        index > 0 ? index - 1 : undefined,
      );
      const answer = found.entries.find(
        (entry) => entry.i === index && entry.role === "agent" && !entry.parentToolUseId,
      );
      if (!answer) throw new CliError(`#${index} is not an answer in that tab`);
      const text = cut(answer.text, maxCharsFlag(flags));
      return output(text, {
        workspaceId: found.workspaceId,
        tabId: found.tab.id,
        answer: { ...answer, text },
      });
    }
    const since = flags.since as number | undefined;
    if (since !== undefined && (!Number.isInteger(since) || since < 0)) {
      throw new CliUsageError("--since takes the # of a message");
    }
    if (flags.all === true && flags.messages !== undefined) {
      throw new CliUsageError("--all reads every message; leave out --messages");
    }
    const messages =
      (flags.messages as number | undefined) ??
      (flags.all === true || since !== undefined ? undefined : 20);
    if (messages !== undefined && (!Number.isInteger(messages) || messages < 1)) {
      throw new CliError("--messages takes a positive whole number", 2);
    }
    const maxChars = maxCharsFlag(flags);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    const read = device
      ? await readPeerChat(ctx, device, flags, selector, {
          ...(messages !== undefined ? { messages } : {}),
          ...(since !== undefined ? { since } : {}),
          subagents: flags.subagents === true,
        }).then((read) => ({
          tab: { id: read.peer.session.tabId, title: read.peer.session.title },
          workspaceId: read.peer.workspace.id,
          ...read,
        }))
      : await readChat(ctx, flags, selector, messages, since);
    const { tab, workspaceId, entries, end, info } = read;
    const nextSince = "nextSince" in read ? read.nextSince : undefined;
    const shown =
      maxChars === undefined
        ? entries
        : entries.map((entry) => ({ ...entry, text: cut(entry.text, maxChars) }));
    const transcript = chatTranscript(info, entries, maxChars);
    const about = chatAboutText(info);
    const state = `${
      info.state === "idle"
        ? `${AGENT_NAMES[info.agent]} in ${tab.title} is idle.`
        : chatStateText(tab, info)
    }${about ? `\n${about}` : ""}`;
    const restarted = since !== undefined && since > end;
    const last = nextSince ?? entries.at(-1)?.i ?? (restarted ? undefined : since);
    const stands = {
      ...infoJson(tab, workspaceId, info, device ?? undefined),
      ...(restarted ? { restarted } : {}),
      ...(nextSince === undefined ? {} : { more: true, last: nextSince }),
    };
    const json = { ...stands, entries: shown, ...(last !== undefined ? { last } : {}) };
    const before = restarted
      ? `The conversation was cleared or rewound: it ends before #${since} now. From its start:\n`
      : since !== undefined && entries.length === 0
        ? `Nothing after #${since}.\n`
        : "";
    const more =
      nextSince === undefined
        ? ""
        : `\nMore messages remain. Continue with --since ${nextSince}, omitting --all and --messages.`;
    return output(
      `${transcript ? `${before}${transcript}\n\n${state}` : `${before}${state}`}${more}`,
      json,
      { records: [...shown, stands] },
    );
  },
};

export const chatTool: CliCommand = {
  path: ["chat", "tool"],
  summary: "Print one tool call of a Claude or Codex tab whole: its input and its output",
  args: "<tab> <call>",
  details:
    "<call> is the number chat read shows by the call (#i), given alone, or the call's id: a\n" +
    "shell drops a # and what follows. The input is printed as JSON, the output as the tool\n" +
    "gave it back.",
  flags: { "max-chars": MAX_CHARS_FLAG, workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    if (positionals.length === 1) {
      throw new CliUsageError(
        "missing <call>: the number chat read shows by it, without its # (a shell drops a # and what follows)",
      );
    }
    const [selector, refArg] = exactArgs(positionals, "tab", "call") as [string, string];
    const maxChars = maxCharsFlag(flags);
    const ref = refArg.replace(/^#/, "");
    const device = await resolveDevice(ctx, deviceFlag(flags));
    const found = device
      ? await peerChatTool(ctx, device, flags, selector, ref)
      : await (async () => {
          const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
          const tab = await resolveChat(ctx, workspace, selector);
          const target = { workspaceId: workspace.id, tabId: tab.id };
          return { ref: target, tool: await ctx.services.ui("chat.tool", { ...target, ref }) };
        })();
    const tool = found.tool;
    const input = typeof tool.input === "string" ? tool.input : JSON.stringify(tool.input, null, 2);
    const lines = [
      `#${tool.i} ${tool.name} (${tool.status})${tool.parentToolUseId ? " (subagent)" : ""}  ${tool.toolUseId}`,
      "── input",
      cut(input ?? "", maxChars),
      tool.result
        ? `── output${tool.result.isError ? " (error)" : ""}\n${cut(tool.result.text, maxChars)}`
        : "── no output yet",
    ];
    const json =
      maxChars === undefined || !tool.result
        ? tool
        : { ...tool, result: { ...tool.result, text: cut(tool.result.text, maxChars) } };
    return output(lines.join("\n"), { ...json, ...found.ref });
  },
};

export const chatSend: CliCommand = {
  path: ["chat", "send"],
  summary: "Send a Claude or Codex tab a message",
  args: "<tab> [text...]",
  details:
    "As its composer sends it: during a turn, the agent reads it after the tool it runs. A text\n" +
    "that starts with a slash command (chat commands lists them), as /goal TEXT, runs it. --now\n" +
    "puts it into the turn at once. With no text, --now has a Claude tab read its unread\n" +
    "messages. --after holds it until the turn ends. For held messages, use the printed id\n" +
    'with chat unsend and chat edit. "-" reads the text from standard input. --file attaches a\n' +
    "file of this computer (this terminal's), written where the tab's agent reads it, its\n" +
    "path after the text; to another computer's tab (--device) it is uploaded first, with\n" +
    `--image at most ${MAX_ATTACHMENTS} in all. Refused while the tab waits for the user to answer a request.\n` +
    "--wait then waits as chat wait does and prints how it ended. Another computer's tab\n" +
    "(--device) also accepts --now and --after. Held peer messages are dropped when its user disables control by agents.",
  flags: {
    now: { type: "boolean", description: "During a turn: into it at once" },
    after: { type: "boolean", description: "During a turn: held until it ends" },
    ...ATTACH_FLAGS,
    wait: { type: "boolean", description: "Then wait until it is done" },
    timeout: TIMEOUT_FLAG,
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector, ...words] = positionals;
    if (selector === undefined) throw new CliUsageError("missing <tab>");
    if (flags.now === true && flags.after === true) {
      throw new CliUsageError("--now or --after, not both");
    }
    const when = flags.now === true ? "now" : flags.after === true ? "after" : undefined;
    const fromStdin = words.length === 1 && words[0] === "-";
    const text = (
      fromStdin ? (ctx.invocation.stdin ?? "").replace(/\r?\n$/, "") : words.join(" ")
    ).trim();
    const files = filesFlag(flags);
    const imagePath = imageFlag(flags);
    const hurry =
      when === "now" && words.length === 0 && files.length === 0 && imagePath === undefined;
    if (text === "" && files.length === 0 && imagePath === undefined && !hurry)
      throw new CliUsageError("nothing to send");
    const timeoutMs = flags.wait === true ? waitTimeout(flags) : null;
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      if (hurry) throw new CliUsageError("--now with no text goes to this computer's tabs");
      if (when === "after" || imagePath !== undefined || files.length > 0)
        requirePeerCli(ctx, device);
      const attached = await attachedOf(ctx, flags);
      checkPeerAttached(device, attached);
      return sendToPeer(ctx, device, flags, selector, text, timeoutMs, when, attached);
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveChat(ctx, workspace, selector);
    if (tab.id === ctx.caller.tabId) {
      throw new CliError("that is this tab; nexus sends only to other tabs");
    }
    const target = { workspaceId: workspace.id, tabId: tab.id };
    if (
      tab.type === "claude" &&
      !files.length &&
      imagePath === undefined &&
      remoteControlCommand(text)
    ) {
      if (timeoutMs !== null || when === "after")
        throw new CliUsageError("Remote Control is a setting change; omit --wait and --after");
      await mayExecute(ctx, workspace, { kind: "chatRemoteControlToggle", detail: tab.title });
      return remoteControlOutput(
        `${tab.title} (${shortId(tab.id)})`,
        target,
        await applyRemoteControl(ctx.services, target),
      );
    }
    if (hurry) {
      if (tab.type !== "claude") throw new CliError("only a Claude tab reads its messages at once");
      await mayExecute(ctx, workspace, { kind: "chatInput", detail: tab.title }, { target: tab });
      await ctx.services.ui("chat.hurry", target);
      return output(`Had ${tab.title} (${shortId(tab.id)}) read its messages now.`, target);
    }
    const given = await attachedOf(ctx, flags);
    const { files: attached, images } = given;
    await mayExecute(
      ctx,
      workspace,
      {
        kind: "chatInput",
        detail: tab.title,
        body: [text, attachedLabel(given)].filter(Boolean).join("\n\n"),
      },
      chatInputTarget(text, tab),
    );
    const sender = await senderOf(ctx);
    const from = sender ? { ...sender, waits: timeoutMs !== null } : undefined;
    const { heldId, submissionId, command } = await ctx.services.ui(
      "chat.send",
      {
        ...target,
        text,
        ...(from ? { from } : {}),
        ...(attached.length > 0 ? { files: attached } : {}),
        ...(images.length ? { images } : {}),
        ...(when ? { when } : {}),
        ...(timeoutMs === null ? {} : { wait: {} }),
      },
      SEND_TIMEOUT_MS,
    );
    const named = `${tab.title} (${shortId(tab.id)})`;
    const sent = command
      ? ranText(text, named, command)
      : heldId
        ? `Held ${when === "after" ? "for after the turn of" : "by"} ${named}, as ${heldId}.`
        : `Sent to ${named}.`;
    const json = {
      ...target,
      text,
      ...(attached.length > 0 ? { files: attached.map((file) => file.name) } : {}),
      ...(heldId ? { heldId } : {}),
      ...(command
        ? {
            command: command.name,
            ...(command.message ? { message: command.message } : {}),
            ...(command.tabId ? { opened: command.tabId } : {}),
          }
        : {}),
    };
    if (timeoutMs === null) return output(sent, json);
    const result = await waitOnChat(ctx, workspace, tab, timeoutMs, submissionId);
    return waitOutput(`${sent}\n${result.text}`, json, result);
  },
};

export const SEND_TIMEOUT_MS = 60_000;

export const chatWait: CliCommand = {
  path: ["chat", "wait"],
  summary: "Wait until a Claude or Codex tab is done, and print its answer",
  args: "<tab...>",
  details:
    "Done means: the turn ended (its last answer is printed), the agent is waiting for the user\n" +
    "to allow a tool or answer a question, or it stopped on an error. A message sent it that it\n" +
    "has not taken yet counts as work. Given several tabs, it waits for the first of them to be\n" +
    'done; to follow tabs across workspaces, see "nexus events". When the wait runs out, nexus\n' +
    "exits with 124; run it again to wait longer.",
  flags: { timeout: TIMEOUT_FLAG, workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    if (positionals.length === 0) throw new CliUsageError("missing <tab>");
    const timeoutMs = waitTimeout(flags);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) return waitOnPeer(ctx, device, flags, positionals, timeoutMs);
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tabs: CliTabInfo[] = [];
    for (const selector of positionals) {
      const tab = await resolveChat(ctx, workspace, selector);
      if (tab.id === ctx.caller.tabId) {
        throw new CliError("that is this tab; it cannot wait on itself");
      }
      if (!tabs.some((t) => t.id === tab.id)) tabs.push(tab);
    }
    const result = await waitOnChats(ctx, workspace, tabs, timeoutMs);
    const which = result.tab ?? (tabs.length === 1 ? tabs[0] : undefined);
    return waitOutput(
      result.text,
      { ...(which ? { tabId: which.id } : {}), workspaceId: workspace.id },
      result,
    );
  },
};
