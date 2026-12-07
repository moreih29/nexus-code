import { shortId } from "../../../../shared/util/short-id";
import { applyRemoteControl, remoteControlOutput } from "../../chat/remote-control";
import { CliUsageError, exactArgs } from "../args";
import { type CliContext, CliError, mayChange } from "../context";
import { type CliCommand, type CliOutput, output } from "../registry";
import { askPeerCli, changePeerCli, DEVICE_FLAG, deviceFlag, resolveDevice } from "../remote";
import { mayExecute } from "../sandbox";
import { openerOf, senderOf } from "../sender";
import { SEND_TIMEOUT_MS } from "./chat";
import {
  type ChatTarget,
  chatTarget,
  claudeOnly,
  named,
  otherChat,
  panelText,
  placeArg,
  withoutAccount,
} from "./chat-control-support";
import { peerCliChat } from "./chat-remote-wait";
import { WORKSPACE_FLAG } from "./flags";

export const chatPanel: CliCommand = {
  path: ["chat", "panel"],
  summary: "Print what a Claude or Codex tab's side panel shows",
  args: "<tab>",
  details:
    "Its goal, to-dos, tasks (background runs, by the id chat stop-task takes), subagents,\n" +
    "changed files, context window, cost, plan limits, MCP servers, Remote Control, and the\n" +
    "messages held for after the turn (by the id chat unsend and chat edit take).",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const target = await peerCliChat(ctx, device, flags, selector);
      const panel = withoutAccount(await askPeerCli(ctx, device, "chat.panel", target.ref));
      return output(panelText(target.title, panel, ctx.services.clock.now()), {
        ...target.json,
        ...panel,
      });
    }
    const target = await chatTarget(ctx, flags, selector);
    const panel = withoutAccount(await ctx.services.ui("chat.panel", target.ref));
    return output(panelText(named(target), panel, ctx.services.clock.now()), {
      ...target.ref,
      ...panel,
    });
  },
};

export const chatUnsend: CliCommand = {
  path: ["chat", "unsend"],
  summary: "Take back a message a Claude or Codex tab holds for after its turn, or has not read",
  args: "<tab> <message>",
  details:
    "<message> is a held message's id (chat send --after prints it, chat panel lists them):\n" +
    "it is taken back whole and its text printed. Or the number chat read shows by a message\n" +
    "sent during a Claude tab's turn that it marks unread: taken back while Claude has not\n" +
    "read it.",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, message] = exactArgs(positionals, "tab", "message") as [string, string];
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const target = await peerCliChat(ctx, device, flags, selector);
      if (!/^#?\d+$/.test(message)) {
        const { text } = await changePeerCli(ctx, device, "chat.unqueue", {
          ...target.ref,
          id: message,
        });
        return output(`Took back the held message from ${target.title}:\n${text}`, {
          ...target.json,
          id: message,
          text,
        });
      }
      if (target.peer.session.kind !== "claude")
        throw new CliError("only Claude can withdraw a message it has not read");
      const i = placeArg(message);
      const item = await askPeerCli(ctx, device, "chat.entryItem", { ...target.ref, i });
      if (item.kind !== "user") throw new CliError(`#${i} is not a message sent to it`);
      const { withdrawn } = await changePeerCli(ctx, device, "chat.withdraw", {
        ...target.ref,
        itemKey: item.itemKey,
      });
      return output(
        withdrawn ? `Took back #${i} from ${target.title}.` : `#${i} was read already; it stays.`,
        { ...target.json, i, withdrawn, ...(item.text !== undefined ? { text: item.text } : {}) },
        { exitCode: withdrawn ? 0 : 1 },
      );
    }
    const target = await otherChat(ctx, flags, selector);
    await mayChange(ctx, target.workspace, { kind: "chatInput", detail: target.tab.title });
    if (!/^#?\d+$/.test(message)) {
      const { text } = await ctx.services.ui("chat.unqueue", { ...target.ref, id: message });
      return output(`Took back the held message from ${named(target)}:\n${text}`, {
        ...target.ref,
        id: message,
        text,
      });
    }
    claudeOnly(target, "take back a message it has not read");
    const i = placeArg(message);
    const item = await ctx.services.ui("chat.entryItem", { ...target.ref, i });
    if (item.kind !== "user") throw new CliError(`#${i} is not a message sent to it`);
    const { withdrawn } = await ctx.services.ui("chat.withdraw", {
      ...target.ref,
      itemKey: item.itemKey,
    });
    if (!withdrawn) {
      return output(
        `#${i} was read already; it stays.`,
        { ...target.ref, i, withdrawn },
        { exitCode: 1 },
      );
    }
    return output(`Took back #${i} from ${named(target)}.`, {
      ...target.ref,
      i,
      withdrawn,
      ...(item.text !== undefined ? { text: item.text } : {}),
    });
  },
};

export function textOf(ctx: CliContext, words: readonly string[]): string {
  const fromStdin = words.length === 1 && words[0] === "-";
  return (fromStdin ? (ctx.invocation.stdin ?? "").replace(/\r?\n$/, "") : words.join(" ")).trim();
}

export const chatEdit: CliCommand = {
  path: ["chat", "edit"],
  summary: "Change the text of a message a Claude or Codex tab holds for after its turn",
  args: "<tab> <id> <text...>",
  details:
    'Its images and files stay. <id> as chat send --after prints it, or chat panel lists it. "-"\n' +
    "reads the text from standard input.",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, id, ...words] = positionals;
    if (selector === undefined) throw new CliUsageError("missing <tab>");
    if (id === undefined) throw new CliUsageError("missing <id>");
    const text = textOf(ctx, words);
    if (text === "") throw new CliUsageError("missing <text>");
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const target = await peerCliChat(ctx, device, flags, selector);
      await changePeerCli(ctx, device, "chat.editHeld", { ...target.ref, id, text });
      return output(`Changed the held message ${id} of ${target.title}.`, {
        ...target.json,
        id,
        text,
      });
    }
    const target = await otherChat(ctx, flags, selector);
    await mayExecute(
      ctx,
      target.workspace,
      {
        kind: "chatInput",
        detail: target.tab.title,
        body: text,
      },
      { target: target.tab },
    );
    await ctx.services.ui("chat.editHeld", { ...target.ref, id, text });
    return output(`Changed the held message ${id} of ${named(target)}.`, {
      ...target.ref,
      id,
      text,
    });
  },
};

export const chatRewind: CliCommand = {
  path: ["chat", "rewind"],
  summary: "Rewind a Claude or Codex tab to before a user message",
  args: "<tab> <message>",
  details:
    "As its rewind button does: the conversation goes back to before the message (the number\n" +
    "chat read shows by it). Claude's --files also restores files; Codex rewinds only the chat.\n" +
    "--preview checks the target and shows what can be restored. Rewinding needs user approval.",
  flags: {
    files: { type: "boolean", description: "Undo Claude's changes to the files since, too" },
    preview: { type: "boolean", description: "Only print what would be undone in the files" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector, message] = exactArgs(positionals, "tab", "message") as [string, string];
    const i = placeArg(message);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const target = await peerCliChat(ctx, device, flags, selector);
      const withFiles = flags.files === true;
      const codex = target.peer.session.kind === "codex";
      if (codex && withFiles) throw new CliError("Codex conversation rewind cannot restore files");
      const item = await askPeerCli(ctx, device, "chat.entryItem", { ...target.ref, i });
      if (item.kind !== "user") throw new CliError(`#${i} is not a message sent to it`);
      const ref = { ...target.ref, itemKey: item.itemKey };
      if (flags.preview === true) {
        const preview = await askPeerCli(ctx, device, "chat.rewindPreview", ref);
        const text = codex
          ? "Codex can rewind the conversation. File restoration is unavailable."
          : preview.canRewind
            ? `Files to restore: ${preview.filesChanged.join(", ") || "none"}`
            : (preview.error ?? "File restoration is unavailable.");
        return output(text, { ...target.json, i, ...preview });
      }
      await changePeerCli(ctx, device, "chat.rewind", { ...ref, files: withFiles });
      return output(`Rewound ${target.title} to before #${i}.`, {
        ...target.json,
        i,
        files: withFiles,
      });
    }
    const target = await (flags.preview === true ? chatTarget : otherChat)(ctx, flags, selector);
    const codex = target.tab.type === "codex";
    const withFiles = flags.files === true;
    if (codex && withFiles) throw new CliError("Codex conversation rewind cannot restore files");
    const item = await ctx.services.ui("chat.entryItem", { ...target.ref, i });
    if (item.kind !== "user") throw new CliError(`#${i} is not a message sent to it`);
    const preview = await ctx.services.ui("chat.rewindPreview", {
      ...target.ref,
      itemKey: item.itemKey,
    });
    const files =
      preview.filesChanged.length === 0
        ? "no file changes to undo"
        : `${preview.filesChanged.length} file${preview.filesChanged.length === 1 ? "" : "s"} (+${preview.insertions} -${preview.deletions}):\n${preview.filesChanged.map((f) => `  ${f}`).join("\n")}`;
    if (flags.preview === true) {
      if (codex) {
        return output(
          `Codex can rewind the conversation to before #${i}. It cannot restore files.`,
          {
            ...target.ref,
            i,
            ...preview,
          },
        );
      }
      const why = preview.canRewind ? "" : `\nIts files cannot be rewound: ${preview.error ?? ""}`;
      return output(`Rewinding to before #${i} with --files undoes ${files}${why}`, {
        ...target.ref,
        i,
        ...preview,
      });
    }
    if (withFiles && !preview.canRewind) {
      throw new CliError(`its files cannot be rewound${preview.error ? `: ${preview.error}` : ""}`);
    }
    await ctx.services.askUser(
      {
        fromWorkspaceId: ctx.caller.workspaceId,
        fromTabId: ctx.caller.tabId,
        toWorkspaceId: target.workspace.id,
        ...(target.workspace.id !== ctx.caller.workspaceId ? { otherWorkspaces: true } : {}),
        change: {
          kind: withFiles ? "chatRewindFiles" : "chatRewind",
          detail: `"${target.tab.title}" (#${i})`,
          body: [item.text ?? "", withFiles ? files : ""].filter(Boolean).join("\n\n"),
        },
      },
      ctx.signal,
    );
    await ctx.services.ui(
      "chat.rewind",
      { ...target.ref, itemKey: item.itemKey, files: withFiles },
      SEND_TIMEOUT_MS,
    );
    const undone = withFiles ? ` and undid ${files}` : "";
    return output(`Rewound ${named(target)} to before #${i}${undone}.`, {
      ...target.ref,
      i,
      files: withFiles,
      ...(item.text !== undefined ? { text: item.text } : {}),
    });
  },
};

export const chatFork: CliCommand = {
  path: ["chat", "fork"],
  summary: "Fork a Claude or Codex conversation into a new tab",
  args: "<tab> [message]",
  details:
    "As its fork buttons do, the new tab opening behind what the window shows: with no\n" +
    "<message>, all of the conversation; from an answer (the number chat read shows by it), up\n" +
    "to it; from a message sent to it, what came before it, the message printed to send again.",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    if (positionals.length > 2) throw new CliUsageError("too many arguments");
    const [selector, message] = positionals;
    if (selector === undefined) throw new CliUsageError("missing <tab>");
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const target = await peerCliChat(ctx, device, flags, selector);
      const item =
        message === undefined
          ? undefined
          : await askPeerCli(ctx, device, "chat.entryItem", {
              ...target.ref,
              i: placeArg(message),
            });
      const reply = await changePeerCli(ctx, device, "chat.fork", {
        ...target.ref,
        ...(item ? { itemKey: item.itemKey } : {}),
      });
      const text = `Forked ${target.title} into tab ${shortId(reply.tabId)}.`;
      return output(reply.draft ? `${text}\nDraft to resend:\n${reply.draft}` : text, {
        ...target.json,
        from: target.ref.tabId,
        ...reply,
      });
    }
    const target = await chatTarget(ctx, flags, selector);
    await mayExecute(ctx, target.workspace, { kind: "chatFork", detail: target.tab.title });
    const itemKey =
      message === undefined
        ? undefined
        : (await ctx.services.ui("chat.entryItem", { ...target.ref, i: placeArg(message) }))
            .itemKey;
    const openedBy = openerOf(await senderOf(ctx));
    ctx.signal?.throwIfAborted();
    const { tabId, draft } = await ctx.services.ui(
      "chat.fork",
      { ...target.ref, ...(itemKey ? { itemKey } : {}), ...(openedBy ? { openedBy } : {}) },
      SEND_TIMEOUT_MS,
    );
    const reach =
      target.workspace.id === ctx.caller.workspaceId
        ? ""
        : ` --workspace ${shortId(target.workspace.id)}`;
    const resend = draft
      ? `\nIts message was not sent; to send it:\n  nexus chat send ${shortId(tabId)}${reach} -  (the text below on standard input)\n${draft}`
      : "";
    return output(`Forked ${named(target)} into tab ${shortId(tabId)}.${resend}`, {
      tabId,
      workspaceId: target.workspace.id,
      from: target.tab.id,
      ...(draft ? { draft } : {}),
    });
  },
};

export const chatBackground: CliCommand = {
  path: ["chat", "background"],
  summary: "Send a Claude tab's running command or subagent to the background",
  args: "<tab> <call>",
  details:
    "As its call's background button does: the turn goes on while it runs, as a task chat\n" +
    "panel lists. <call> is the number chat read shows by the call, or the call's id.",
  flags: { workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, call] = exactArgs(positionals, "tab", "call") as [string, string];
    const target = await otherChat(ctx, flags, selector);
    claudeOnly(target, "send a call to the background");
    const tool = await ctx.services.ui("chat.tool", { ...target.ref, ref: call.replace(/^#/, "") });
    await mayChange(ctx, target.workspace, {
      kind: "chatBackground",
      detail: `${tool.name} (${target.tab.title})`,
    });
    await ctx.services.ui("chat.background", { ...target.ref, toolUseId: tool.toolUseId });
    return output(`Sent ${tool.name} (#${tool.i}) of ${named(target)} to the background.`, {
      ...target.ref,
      i: tool.i,
      toolUseId: tool.toolUseId,
    });
  },
};

export const chatStopTask: CliCommand = {
  path: ["chat", "stop-task"],
  summary: "Stop one of a Claude tab's tasks (a background run)",
  args: "<tab> <task>",
  details: "As the stop button by it in its panel does; <task> is its id, as chat panel lists it.",
  flags: { workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, taskId] = exactArgs(positionals, "tab", "task") as [string, string];
    const target = await otherChat(ctx, flags, selector);
    claudeOnly(target, "stop a task");
    await mayChange(ctx, target.workspace, {
      kind: "chatTaskStop",
      detail: `${taskId} (${target.tab.title})`,
    });
    await ctx.services.ui("chat.stopTask", { ...target.ref, taskId });
    return output(`Stopped the task ${taskId} of ${named(target)}.`, { ...target.ref, taskId });
  },
};

export const chatRemoteControl: CliCommand = {
  path: ["chat", "remote-control"],
  summary: "Turn a Claude tab's Remote Control on or off",
  args: "<tab> <on|off>",
  details:
    "As the switch in its panel does: with it on, the session can be driven from claude.ai\n" +
    "and the Claude app, at the address printed. Follows the workspace change policy.",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, turn] = exactArgs(positionals, "tab", "on|off") as [string, string];
    if (turn !== "on" && turn !== "off") throw new CliUsageError('it is "on" or "off"');
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const target = await peerCliChat(ctx, device, flags, selector);
      if (target.peer.session.kind !== "claude")
        throw new CliError("Remote Control is available only in Claude");
      const enabled = turn === "on";
      const result = await changePeerCli(ctx, device, "chat.remoteControl", {
        ...target.ref,
        enabled,
      });
      return remoteControlOutput(target.title, target.json, {
        ...result,
        enabled: result.enabled ?? enabled,
      });
    }
    const target = await otherChat(ctx, flags, selector);
    claudeOnly(target, "have Remote Control");
    return setRemoteControl(ctx, target, turn === "on");
  },
};

export async function setRemoteControl(
  ctx: CliContext,
  target: ChatTarget,
  enabled?: boolean,
): Promise<CliOutput> {
  const kind =
    enabled === undefined
      ? "chatRemoteControlToggle"
      : enabled
        ? "chatRemoteControlOn"
        : "chatRemoteControlOff";
  if (enabled === false) await mayChange(ctx, target.workspace, { kind, detail: target.tab.title });
  else await mayExecute(ctx, target.workspace, { kind, detail: target.tab.title });
  return remoteControlOutput(
    named(target),
    target.ref,
    await applyRemoteControl(ctx.services, target.ref, enabled),
  );
}
