import type { CliTabInfo } from "../../../../shared/cli/ui";
import { CHAT_MODES } from "../../../../shared/sessions/chat-modes";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, exactArgs } from "../args";
import type { ChangeRequest } from "../consent";
import { type CliContext, CliError, mayChange, resolveTab, resolveWorkspace } from "../context";
import { type CliCommand, type CliOutput, output } from "../registry";
import { askPeerCli, changePeerCli, DEVICE_FLAG, deviceFlag, resolveDevice } from "../remote";
import { callerSandboxLevel, mayExecute, sandboxLevel } from "../sandbox";
import { answerPeer } from "./chat-remote";
import { peerCliChat } from "./chat-remote-wait";
import {
  type CallerMode,
  isChatTab,
  logDelegation,
  readInstructionsFile,
  resolveChat,
  verifiedChatMode,
} from "./chat-shared";
import { WORKSPACE_FLAG } from "./flags";
import { workspaceTabs } from "./terminal-support";

const ASKS_TO_RUN = "asks to run ";

const USERS_TO_ANSWER = new Set(["AskUserQuestion", "ExitPlanMode"]);

async function unrestrictedCaller(ctx: CliContext): Promise<CallerMode | undefined> {
  const caller = await verifiedChatMode(ctx);
  if (caller?.mode && caller.mode === CHAT_MODES[caller.agent].dangerous) return caller;
}

async function delegatedCaller(ctx: CliContext): Promise<CallerMode | undefined> {
  const caller = await unrestrictedCaller(ctx);
  if (
    caller &&
    (await callerSandboxLevel(ctx)) ===
      sandboxLevel(caller.agent, CHAT_MODES[caller.agent].dangerous)
  ) {
    return caller;
  }
}

async function mayAnswer(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  change: ChangeRequest["change"],
): Promise<CallerMode | undefined> {
  const other = workspace.id !== ctx.caller.workspaceId;
  if (await delegatedCaller(ctx)) {
    if (other) await mayChange(ctx, workspace, change);
    const caller = await delegatedCaller(ctx);
    if (caller) return caller;
  }
  if (change.kind === "permissionAllow") {
    await mayExecute(ctx, workspace, change, { alwaysAsk: true });
  } else {
    await ctx.services.askUser(
      {
        fromWorkspaceId: ctx.caller.workspaceId,
        fromTabId: ctx.caller.tabId,
        toWorkspaceId: workspace.id,
        change: { ...change, eachTime: true },
        ...(other ? { otherWorkspaces: true } : {}),
      },
      ctx.signal,
    );
  }
}

async function answeringTab(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  selector: string,
): Promise<CliTabInfo> {
  const tabs = await workspaceTabs(ctx, workspace.id);
  try {
    return resolveTab(
      ctx,
      tabs.filter(isChatTab),
      selector,
      `Claude or Codex tab in ${workspace.name}`,
    );
  } catch (error) {
    const terminals = tabs.filter((tab) => tab.type === "terminal");
    try {
      return resolveTab(ctx, terminals, selector, `terminal in ${workspace.name}`);
    } catch {
      throw error;
    }
  }
}

export async function answerTerminal(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  tab: CliTabInfo,
  decision: "allow" | "deny",
  message: string | undefined,
  stop: boolean,
): Promise<CliOutput> {
  if (message !== undefined) {
    throw new CliUsageError("--message goes to a Claude or Codex tab, not a terminal");
  }
  const [ask] = [...ctx.services.claudeAsks(workspace.id, tab.id)].sort(
    (a, b) => a.since - b.since,
  );
  if (!ask) throw new CliError(`${tab.title} waits on no permission request`);
  if (USERS_TO_ANSWER.has(ask.tool)) {
    throw new CliError(`${tab.title} asks the user; that is the user's to answer in the app`);
  }
  const what = [ask.tool, ask.target].filter(Boolean).join(" ");
  const delegated = await mayAnswer(ctx, workspace, {
    kind: decision === "allow" ? "permissionAllow" : "permissionDeny",
    detail: `${ask.tool} (${tab.title})`,
    body: what,
  });
  const answer = decision === "allow" ? "allow" : stop ? "denyStop" : "deny";
  if (!(await ctx.services.answerClaudeAsk(workspace.id, tab.id, ask.id, answer))) {
    if (answer === "denyStop" && ask.agentId !== undefined) {
      throw new CliError("a subagent's request cannot stop the turn");
    }
    if (ctx.services.claudeAsks(workspace.id, tab.id).some(({ id }) => id === ask.id)) {
      throw new CliError(
        "the answer could not be delivered; try again if the request is still open",
      );
    }
    throw new CliError("that request no longer waits for an answer");
  }
  if (delegated) logDelegation(ctx, tab.id, delegated);
  const target = { workspaceId: workspace.id, tabId: tab.id };
  return output(`${decision === "allow" ? "Allowed" : "Denied"} ${what} in ${tab.title}.`, {
    ...target,
    decision,
    tool: ask.tool,
  });
}

export const chatAnswer: CliCommand = {
  path: ["chat", "answer"],
  summary: "Allow or deny the tool a Claude or Codex tab, or a terminal's Claude Code, asks to run",
  args: "<tab> <allow|deny>",
  details:
    "Answers the permission request the tab waits on, as the user would in it; --message tells\n" +
    "the agent why with a deny, --stop stops its turn too. A terminal's Claude Code is answered\n" +
    "as the app's card answers it. A question or a plan the agent puts to the user is theirs\n" +
    "to answer in the app. A verified local chat tab in an unrestricted mode can approve\n" +
    "or deny a tool as requested, once. Other local callers need the user's approval. A tab in\n" +
    "another workspace also follows the setting for changing other workspaces (off refuses).\n" +
    "On another device, the receiving device's Remote agent policy applies.",
  flags: {
    message: { type: "string", value: "TEXT", description: "With deny: what to tell the agent" },
    stop: { type: "boolean", description: "With deny: stop the turn too" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector, decision] = exactArgs(positionals, "tab", "answer") as [string, string];
    if (decision !== "allow" && decision !== "deny") {
      throw new CliUsageError('the answer is "allow" or "deny"');
    }
    const message = (flags.message as string | undefined)?.trim();
    if (message !== undefined && decision !== "deny") {
      throw new CliUsageError("--message goes with deny");
    }
    const stop = flags.stop === true;
    if (stop && decision !== "deny") throw new CliUsageError("--stop goes with deny");
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      if (stop) throw new CliUsageError("--stop goes to this computer's tabs");
      return answerPeer(ctx, device, flags, selector, decision, message);
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await answeringTab(ctx, workspace, selector);
    if (tab.id === ctx.caller.tabId) {
      throw new CliError("that is this tab; its requests are the user's to answer");
    }
    if (tab.type === "terminal") {
      return answerTerminal(ctx, workspace, tab, decision, message, stop);
    }
    const target = { workspaceId: workspace.id, tabId: tab.id };
    const info = await ctx.services.ui("chat.state", target);
    const asked = info.state === "asking" ? (info.message ?? "") : "";
    if (!asked.startsWith(ASKS_TO_RUN) || !info.request || USERS_TO_ANSWER.has(info.request.tool)) {
      throw new CliError(
        asked === ""
          ? `${tab.title} waits on no permission request`
          : `${tab.title} ${asked}; that is the user's to answer in the app`,
      );
    }
    const tool = asked.slice(ASKS_TO_RUN.length);
    const delegated = await mayAnswer(ctx, workspace, {
      kind: decision === "allow" ? "permissionAllow" : "permissionDeny",
      detail: `${info.request.tool} (${tab.title})`,
      body: info.request.input,
    });
    await ctx.services.ui("chat.answer", {
      ...target,
      decision,
      ...(message ? { message } : {}),
      ...(stop ? { stop } : {}),
      expect: info.request.id,
    });
    if (delegated) logDelegation(ctx, tab.id, delegated);
    return output(`${decision === "allow" ? "Allowed" : "Denied"} ${tool} in ${tab.title}.`, {
      ...target,
      decision,
      tool,
    });
  },
};

export const chatInstructions: CliCommand = {
  path: ["chat", "instructions"],
  summary: "View or edit a chat tab's instructions",
  args: "<tab>",
  details:
    "Use exactly one of --show, --set-file FILE, or --clear. All three work with --device. " +
    "Edits apply from the next message.",
  flags: {
    show: { type: "boolean", description: "Print the combined instructions for the tab" },
    "set-file": {
      type: "string",
      value: "FILE",
      description: "Replace the session layer with UTF-8 text from FILE",
    },
    clear: { type: "boolean", description: "Clear the session layer" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    const show = flags.show === true;
    const file = flags["set-file"] as string | undefined;
    const clear = flags.clear === true;
    if ([show, file !== undefined, clear].filter(Boolean).length !== 1) {
      throw new CliUsageError("use exactly one of --show, --set-file FILE, or --clear");
    }
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const target = await peerCliChat(ctx, device, flags, selector);
      const { instructions } = show
        ? await askPeerCli(ctx, device, "chat.instructions", target.ref)
        : await changePeerCli(ctx, device, "chat.instructions.set", {
            ...target.ref,
            text: file === undefined ? "" : await readInstructionsFile(ctx, file),
          });
      return output(show ? instructions : `Updated session instructions for ${target.title}.`, {
        ...target.json,
        instructions,
      });
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveChat(ctx, workspace, selector);
    const target = { workspaceId: workspace.id, tabId: tab.id };
    const text = file === undefined ? "" : await readInstructionsFile(ctx, file);
    if (!show) {
      await mayExecute(
        ctx,
        workspace,
        {
          kind: "chatSettings",
          detail: tab.title,
          ...(text ? { body: text } : {}),
        },
        { target: tab },
      );
    }
    const { instructions } = await ctx.services.ui(
      "chat.instructions",
      show ? target : { ...target, text },
    );
    return output(
      show ? instructions : `Updated session instructions for ${tab.title} (${shortId(tab.id)}).`,
      {
        ...target,
        instructions,
      },
    );
  },
};
