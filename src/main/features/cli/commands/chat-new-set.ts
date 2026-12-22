import type { CliChatEntry, CliChatInfo, CliTabInfo } from "../../../../shared/cli/ui";
import { CHAT_MODES, loosens } from "../../../../shared/sessions/chat-modes";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, exactArgs, type ParsedArgs } from "../args";
import type { ChangeRequest } from "../consent";
import { type CliContext, CliError, mayChange, placementFor, resolveWorkspace } from "../context";
import { absolutePath, chatFolder } from "../paths";
import { type CliCommand, type CliOutput, output } from "../registry";
import { DEVICE_FLAG, deviceFlag, resolveDevice } from "../remote";
import { mayExecute, sandboxLevel } from "../sandbox";
import { openerOf, senderOf } from "../sender";
import {
  ATTACH_FLAGS,
  attachedLabel,
  attachedOf,
  attaches,
  type CliAttached,
  checkPeerAttached,
} from "./chat-attach";
import { SEND_TIMEOUT_MS } from "./chat-read-send";
import { interruptPeer, newPeerChat, setPeerChat } from "./chat-remote";
import {
  type CallerMode,
  chatAgentFlag,
  logDelegation,
  mayLoosen,
  readInstructionsFile,
  resolveChat,
  SETTING_FLAGS,
  settingsFlags,
} from "./chat-shared";
import { AGENT_NAMES, choicesText } from "./chat-text";
import { WORKSPACE_FLAG } from "./flags";

export const chatNew: CliCommand = {
  path: ["chat", "new"],
  summary: "Open a Claude or Codex tab, sending it a prompt if given",
  details:
    "The tab opens behind this terminal unless --show, in this directory unless --cwd (in the\n" +
    "workspace's folder when this directory is in no workspace or git checkout). With\n" +
    "--prompt its program starts at once, shown or not, and is sent the prompt as its composer\n" +
    "sends it. Its id is printed for chat wait/read/send. --model, --effort and --mode are\n" +
    "set before the prompt. A verified local chat tab can grant a mode up to its current\n" +
    "permission level. Other local increases require user approval, and unrestricted modes\n" +
    "require a grant from an unrestricted tab. --instructions-file reads the\n" +
    "new tab's session instructions from a UTF-8 file on this computer. --file and --image\n" +
    "go with the first message, as chat send attaches them.",
  flags: {
    agent: { type: "string", value: "AGENT", description: "claude (default) or codex" },
    prompt: { type: "string", value: "TEXT", description: "The first message" },
    ...ATTACH_FLAGS,
    "instructions-file": {
      type: "string",
      value: "FILE",
      description: "Set the new tab's session instructions from FILE",
    },
    cwd: { type: "string", value: "DIR", description: "Run it in DIR (default: this directory)" },
    show: { type: "boolean", description: "Show it, beside this terminal" },
    profile: {
      type: "string",
      value: "NAME",
      description: "Run it with that agent profile (default: the workspace's)",
    },
    ...SETTING_FLAGS,
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const instructionFile = flags["instructions-file"] as string | undefined;
    if (instructionFile !== undefined && deviceFlag(flags) !== undefined) {
      throw new CliUsageError("--instructions-file goes to this computer's tabs; omit --device");
    }
    const agent = chatAgentFlag(flags.agent, "claude");
    const prompt = ((flags.prompt as string | undefined) ?? "").trim();
    const deviceSelector = deviceFlag(flags);
    const settings = settingsFlags(agent, flags, deviceSelector === undefined);
    const device = await resolveDevice(ctx, deviceSelector);
    const given = attaches(flags) ? await attachedOf(ctx, flags) : undefined;
    if (device) {
      if (given) checkPeerAttached(device, given);
      const folder = typeof flags.cwd === "string" ? flags.cwd : undefined;
      return newPeerChat(ctx, device, flags, {
        agent,
        prompt,
        ...(folder ? { folder } : {}),
        settings,
        ...(given ? { attached: given } : {}),
      });
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const dir = flags.cwd as string | undefined;
    const cwd = dir !== undefined ? absolutePath(ctx, workspace, dir) : chatFolder(ctx, workspace);
    const instructions =
      instructionFile === undefined ? undefined : await readInstructionsFile(ctx, instructionFile);
    const body = [prompt, given ? attachedLabel(given) : "", instructions]
      .filter(Boolean)
      .join("\n\n");
    const level = sandboxLevel(agent, settings.mode);
    const needsModeGrant =
      settings.mode !== undefined &&
      (settings.mode === CHAT_MODES[agent].dangerous ||
        loosens(agent, CHAT_MODES[agent].fallback, settings.mode));
    const change: ChangeRequest["change"] = {
      kind: "chatNew",
      detail: AGENT_NAMES[agent],
      ...(body ? { body } : {}),
    };
    if (needsModeGrant) await mayChange(ctx, workspace, change, ctx.signal);
    else await mayExecute(ctx, workspace, change, { level });
    const delegated =
      settings.mode === undefined
        ? undefined
        : await mayLoosen(
            ctx,
            workspace,
            agent,
            `"${AGENT_NAMES[agent]}"`,
            settings.mode,
            CHAT_MODES[agent].fallback,
            ctx.signal,
            body,
          );
    const allowDangerousMode = delegated && settings.mode === CHAT_MODES[agent].dangerous;
    const setting = Object.keys(settings).length > 0;
    const sender = await senderOf(ctx);
    const openedBy = openerOf(sender);
    ctx.signal?.throwIfAborted();
    const opened = await ctx.services.ui(
      "chat.open",
      {
        workspaceId: workspace.id,
        agent,
        cwd,
        prompt: given ? "" : prompt,
        ...(instructions === undefined ? {} : { instructions }),
        ...(sender && prompt !== "" && !given ? { from: sender } : {}),
        ...(openedBy ? { openedBy } : {}),
        placement: placementFor(ctx, workspace, flags.show !== true),
        ...(setting ? { settings } : {}),
        ...(allowDangerousMode ? { allowDangerousMode } : {}),
        ...(typeof flags.profile === "string" && flags.profile.trim() !== ""
          ? { profile: flags.profile.trim() }
          : {}),
      },
      setting || prompt !== "" ? SEND_TIMEOUT_MS : undefined,
    );
    const { tabId } = opened;
    const error =
      opened.error ??
      (given
        ? await sendAttached(ctx, { workspaceId: workspace.id, tabId }, prompt, given, sender)
        : undefined);
    const prompted = prompt !== "" || given !== undefined;
    const reach =
      workspace.id === ctx.caller.workspaceId ? "" : ` --workspace ${shortId(workspace.id)}`;
    if (error !== undefined) {
      const failure =
        setting && opened.error ? "could not set it" : "could not submit its first prompt";
      const sent = prompted ? " The prompt was not sent." : "";
      return output(
        `Opened ${AGENT_NAMES[agent]} tab ${shortId(tabId)} in ${cwd}, but ${failure}: ${error}.${sent}`,
        { tabId, workspaceId: workspace.id, agent, cwd, error },
        { exitCode: 1 },
      );
    }
    if (delegated) logDelegation(ctx, tabId, delegated, settings.mode);
    const text = !prompted
      ? `Opened ${AGENT_NAMES[agent]} tab ${shortId(tabId)} in ${cwd}.`
      : `Opened ${AGENT_NAMES[agent]} tab ${shortId(tabId)} in ${cwd} and sent it the prompt. To wait for it:\n` +
        `  nexus chat wait ${shortId(tabId)}${reach}`;
    return output(text, {
      tabId,
      workspaceId: workspace.id,
      agent,
      cwd,
      ...(setting ? { settings } : {}),
    });
  },
};

export async function sendAttached(
  ctx: CliContext,
  target: { workspaceId: string; tabId: string },
  text: string,
  { files, images }: CliAttached,
  from: Awaited<ReturnType<typeof senderOf>>,
): Promise<string | undefined> {
  try {
    await ctx.services.ui(
      "chat.send",
      {
        ...target,
        text,
        ...(from ? { from } : {}),
        ...(files.length > 0 ? { files } : {}),
        ...(images.length > 0 ? { images } : {}),
      },
      SEND_TIMEOUT_MS,
    );
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export const chatInterrupt: CliCommand = {
  path: ["chat", "interrupt"],
  summary: "Stop the turn a Claude or Codex tab is working on",
  args: "<tab>",
  details:
    "As its stop button does: the agent stops what it runs, and the tab waits for a message.\n" +
    "Messages queued in it stay queued.",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) return interruptPeer(ctx, device, flags, selector);
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveChat(ctx, workspace, selector);
    if (tab.id === ctx.caller.tabId) {
      throw new CliError("that is this tab; nexus stops only other tabs");
    }
    await mayChange(ctx, workspace, { kind: "chatInterrupt", detail: tab.title });
    const target = { workspaceId: workspace.id, tabId: tab.id };
    await ctx.services.ui("chat.interrupt", target);
    return output(`Stopped the turn of ${tab.title} (${shortId(tab.id)}).`, target);
  },
};

export const chatSet: CliCommand = {
  path: ["chat", "set"],
  summary: "Set a Claude or Codex tab's model, effort, permission mode or profile, or list them",
  args: "<tab>",
  details:
    "As its composer's menus set them, for its next turn on. With no flag, prints what it runs\n" +
    "with and what it takes: the models its program lists, its model's efforts, the modes.\n" +
    "Its program must run: a tab whose program ended starts it again with a message. A\n" +
    "verified local chat tab can grant a mode up to its current permission level. Other\n" +
    "local increases require user approval, and unrestricted modes require a grant from an\n" +
    "unrestricted tab.\n" +
    "--profile runs it with another agent profile (another account or settings), as its\n" +
    "profile chip does: its conversation goes on there, or a new one starts with --new. Not\n" +
    "while it works or asks the user.",
  flags: {
    ...SETTING_FLAGS,
    profile: { type: "string", value: "NAME", description: "Run it with that agent profile" },
    new: { type: "boolean", description: "With --profile: start a new conversation there" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      return setPeerChat(ctx, device, flags, selector, (agent) => settingsFlags(agent, flags));
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveChat(ctx, workspace, selector);
    const agent: ChatAgent = tab.type === "codex" ? "codex" : "claude";
    const settings = settingsFlags(agent, flags, true);
    const target = { workspaceId: workspace.id, tabId: tab.id };
    const profile = typeof flags.profile === "string" ? flags.profile.trim() : undefined;
    if (flags.new === true && profile === undefined) {
      throw new CliUsageError("--new goes with --profile");
    }
    if (profile !== undefined) {
      if (profile === "") throw new CliUsageError("--profile takes a profile's name");
      if (Object.keys(settings).length > 0) {
        throw new CliUsageError("--profile goes alone; set the model, effort or mode after it");
      }
      return setProfile(ctx, workspace, tab, profile, flags.new === true);
    }
    if (Object.keys(settings).length === 0) {
      const choices = await ctx.services.ui(
        "chat.settings",
        { ...target, settings: {} },
        SEND_TIMEOUT_MS,
      );
      return output(choicesText(tab, choices), { ...target, ...choices });
    }
    if (tab.id === ctx.caller.tabId) {
      throw new CliError("that is this tab; its settings are the user's to change");
    }
    await mayChange(ctx, workspace, { kind: "chatSettings", detail: tab.title });
    let delegated: CallerMode | undefined;
    const dangerous = settings.mode === CHAT_MODES[agent].dangerous;
    let expectedMode: string | undefined;
    if (settings.mode !== undefined) {
      if (dangerous) {
        delegated = await mayLoosen(ctx, workspace, agent, `"${tab.title}"`, settings.mode);
      }
      expectedMode = (
        await ctx.services.ui("chat.settings", { ...target, settings: {} }, SEND_TIMEOUT_MS)
      ).mode;
      if (!dangerous) {
        delegated = await mayLoosen(
          ctx,
          workspace,
          agent,
          `"${tab.title}"`,
          settings.mode,
          expectedMode,
        );
      }
    }
    const choices = await ctx.services.ui(
      "chat.settings",
      {
        ...target,
        settings,
        ...(expectedMode === undefined ? {} : { expectedMode }),
        ...(dangerous ? { allowDangerousMode: true } : {}),
      },
      SEND_TIMEOUT_MS,
    );
    if (delegated && choices.mode === settings.mode) {
      logDelegation(ctx, tab.id, delegated, settings.mode);
    }
    const set = [
      `model ${choices.model ?? "(its default)"}`,
      `effort ${choices.effort ?? "(the model's default)"}`,
      `mode ${choices.mode}`,
    ].join(", ");
    return output(`${tab.title} (${shortId(tab.id)}) now runs with ${set}.`, {
      ...target,
      ...choices,
    });
  },
};

async function setProfile(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  tab: CliTabInfo,
  profile: string,
  fresh: boolean,
): Promise<CliOutput> {
  if (tab.id === ctx.caller.tabId) {
    throw new CliError("that is this tab; its profile is the user's to change");
  }
  await mayChange(ctx, workspace, { kind: "chatSettings", detail: tab.title });
  const target = { workspaceId: workspace.id, tabId: tab.id };
  const names = await ctx.services.ui("chat.profile", {
    ...target,
    profile,
    fresh,
    dryRun: true,
  });
  await mayExecute(
    ctx,
    workspace,
    {
      kind: fresh ? "chatProfileNew" : "chatProfile",
      detail: `"${tab.title}" (${names.from} → ${names.to})`,
    },
    { skipWorkspacePolicy: true },
  );
  const { from, to } = await ctx.services.ui(
    "chat.profile",
    { ...target, profile, fresh },
    SEND_TIMEOUT_MS,
  );
  const text = fresh
    ? `${tab.title} (${shortId(tab.id)}) now runs with the profile "${to}", in a new conversation.`
    : `${tab.title} (${shortId(tab.id)}) now runs with the profile "${to}"; its conversation goes on there.`;
  return output(text, { ...target, from, profile: to, fresh });
}

export async function readChat(
  ctx: CliContext,
  flags: ParsedArgs["flags"],
  selector: string,
  messages: number | undefined,
  since: number | undefined,
): Promise<{
  tab: CliTabInfo;
  workspaceId: string;
  entries: CliChatEntry[];
  end: number;
  info: CliChatInfo;
}> {
  const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
  const tab = await resolveChat(ctx, workspace, selector);
  const { entries, end, ...info } = await ctx.services.ui("chat.read", {
    workspaceId: workspace.id,
    tabId: tab.id,
    ...(messages !== undefined ? { messages } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(flags.subagents === true ? { subagents: true } : {}),
  });
  return { tab, workspaceId: workspace.id, entries, end, info };
}
