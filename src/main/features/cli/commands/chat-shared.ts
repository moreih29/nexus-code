import { INSTRUCTION_LIMIT, InstructionTextSchema } from "../../../../shared/chat/instructions";
import type {
  CliChatEntry,
  CliChatInfo,
  CliChatSettings,
  CliTabInfo,
} from "../../../../shared/cli/ui";
import { createLogger } from "../../../../shared/log/main";
import { CHAT_MODES, chatModeNamed, grants, loosens } from "../../../../shared/sessions/chat-modes";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { cutText } from "../../../../shared/util/cut-text";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, type ParsedArgs, parseDuration } from "../args";
import { type CliContext, type CliDevice, CliError, resolveTab } from "../context";
import { oneLine } from "../format";
import { callerPath } from "../paths";
import { type CliOutput, output } from "../registry";
import { deviceRef } from "../remote";
import { mayExecute, sandboxLevel } from "../sandbox";
import { DEFAULT_WAIT_MS, MAX_WAIT_MS, WAIT_POLL_MS, type WaitResult } from "../wait";
import { AGENT_NAMES, chatStateText } from "./chat-text";
import { workspaceTabs } from "./terminal-support";

const log = createLogger("cli");

export function chatAgentFlag(value: unknown, fallback: ChatAgent): ChatAgent {
  if (value === undefined) return fallback;
  const name = String(value).trim().toLowerCase();
  if (name === "claude" || name === "codex") return name;
  throw new CliUsageError("--agent is claude or codex");
}

export function isChatTab(tab: CliTabInfo): boolean {
  return tab.type === "claude" || tab.type === "codex";
}

export async function resolveChat(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  selector: string,
): Promise<CliTabInfo> {
  const tabs = (await workspaceTabs(ctx, workspace.id)).filter(isChatTab);
  return resolveTab(ctx, tabs, selector, `Claude or Codex tab in ${workspace.name}`);
}

export function chatAboutText(info: CliChatInfo): string {
  const lines: string[] = [];
  if (info.profile) lines.push(`Profile: ${info.profile}.`);
  if (info.goal) {
    const { objective, status, reason } = info.goal;
    const why = reason ? ` (${oneLine(reason, 300)})` : "";
    lines.push(`Goal, ${status}: ${oneLine(objective, 300)}${why}`);
  }
  return lines.join("\n");
}

const ROLE_LABELS: Readonly<Record<CliChatEntry["role"], string>> = {
  user: "user",
  agent: "agent",
  tool: "tool",
  notice: "note",
};

export function cut(text: string, maxChars: number | undefined): string {
  if (maxChars === undefined || text.length <= maxChars) return text;
  return `${cutText(text, maxChars)}… [+${text.length - maxChars} chars]`;
}

export function chatTranscript(
  info: CliChatInfo,
  entries: readonly CliChatEntry[],
  maxChars?: number,
): string {
  return entries
    .map((entry) => {
      const label = entry.role === "agent" ? info.agent : ROLE_LABELS[entry.role];
      const sub = entry.parentToolUseId ? " (subagent)" : "";
      const unread = entry.role === "user" && entry.status === "unread" ? " (unread)" : "";
      return entry.role === "tool" || entry.role === "notice"
        ? `[${label} #${entry.i}]${sub} ${cut(entry.text, maxChars)}`
        : `── ${label} #${entry.i}${unread}\n${cut(entry.text, maxChars)}`;
    })
    .join("\n");
}

export function infoJson(
  tab: { readonly id: string; readonly title: string },
  workspaceId: string,
  info: CliChatInfo,
  device?: CliDevice,
) {
  return {
    tabId: tab.id,
    workspaceId,
    ...(device ? { device: deviceRef(device) } : {}),
    title: tab.title,
    agent: info.agent,
    state: info.state,
    ...(info.message ? { message: info.message } : {}),
    ...(info.since !== undefined ? { since: info.since } : {}),
    ...(info.profile ? { profile: info.profile } : {}),
    ...(info.goal ? { goal: info.goal } : {}),
    ...(info.failure ? { failure: info.failure } : {}),
    ...(info.limitResume ? { limitResume: info.limitResume } : {}),
  };
}

export function maxCharsFlag(flags: ParsedArgs["flags"]): number | undefined {
  const value = flags["max-chars"] as number | undefined;
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 1) {
    throw new CliUsageError("--max-chars takes a positive whole number");
  }
  return value;
}

export const MAX_CHARS_FLAG = {
  type: "number",
  value: "N",
  description: "Cut each message to N characters, saying how many are left out",
} as const;

export function waitTimeout(flags: ParsedArgs["flags"]): number {
  const timeoutMs =
    flags.timeout === undefined
      ? DEFAULT_WAIT_MS
      : parseDuration(flags.timeout as string, "timeout");
  if (timeoutMs > MAX_WAIT_MS) throw new CliUsageError("--timeout is at most 30m");
  return timeoutMs;
}

export const TIMEOUT_FLAG = {
  type: "string",
  value: "DURATION",
  description: "Stop waiting after DURATION, such as 90s or 5m (default 10m, at most 30m)",
} as const;

export type ChatWaitResult = WaitResult &
  Pick<CliChatInfo, "failure" | "limitResume"> & { tab?: CliTabInfo };

export async function waitOnChats(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  tabs: readonly CliTabInfo[],
  timeoutMs: number,
  submissionId?: string,
): Promise<ChatWaitResult> {
  const { clock } = ctx.services;
  const startedAt = clock.now();
  const ends = tabs.map((tab) =>
    ctx.services.waits.begin(ctx.caller, { workspaceId: workspace.id, tabId: tab.id }, startedAt),
  );
  try {
    for (;;) {
      const open = new Set((await workspaceTabs(ctx, workspace.id)).map((t) => t.id));
      for (const tab of tabs) {
        if (!open.has(tab.id)) {
          return { done: true, state: "closed", text: `${tab.title} was closed.`, tab };
        }
        const info = await ctx.services.ui("chat.state", {
          workspaceId: workspace.id,
          tabId: tab.id,
          ...(submissionId ? { submissionId } : {}),
        });
        if (info.state !== "working") {
          return {
            done: true,
            state: info.state,
            text: chatStateText(tab, info),
            ...(info.message ? { message: info.message } : {}),
            ...(info.failure ? { failure: info.failure } : {}),
            ...(info.limitResume ? { limitResume: info.limitResume } : {}),
            tab,
          };
        }
      }
      if (clock.now() - startedAt >= timeoutMs || ctx.signal?.aborted) {
        const which = tabs.length === 1 ? (tabs[0] as CliTabInfo).title : "every tab";
        return {
          done: false,
          state: "timeout",
          text: `${which} was still working when the wait ran out; see it with "nexus chat read".`,
        };
      }
      await clock.sleep(WAIT_POLL_MS);
    }
  } finally {
    for (const end of ends) end();
  }
}

export function waitOnChat(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  tab: CliTabInfo,
  timeoutMs: number,
  submissionId?: string,
): Promise<ChatWaitResult> {
  return waitOnChats(ctx, workspace, [tab], timeoutMs, submissionId);
}

export function waitOutput(
  text: string,
  json: Record<string, unknown>,
  result: ChatWaitResult,
): CliOutput {
  return output(
    text,
    {
      ...json,
      state: result.state,
      ...(result.message ? { message: result.message } : {}),
      ...(result.failure ? { failure: result.failure } : {}),
      ...(result.limitResume ? { limitResume: result.limitResume } : {}),
    },
    result.done ? {} : { exitCode: 124 },
  );
}

export const SETTING_FLAGS = {
  model: {
    type: "string",
    value: "MODEL",
    description: "The model, by a name its model menu lists (chat set <tab> lists them)",
  },
  effort: { type: "string", value: "LEVEL", description: "The effort, one the model takes" },
  mode: {
    type: "string",
    value: "MODE",
    description:
      "Use plan, default, acceptEdits, auto or bypassPermissions for Claude, and readOnly, auto or fullAccess for Codex",
  },
} as const;

export function settingsFlags(
  agent: ChatAgent,
  flags: ParsedArgs["flags"],
  local = false,
): CliChatSettings {
  const given = (name: string): string | undefined => {
    const value = flags[name] as string | undefined;
    if (value === undefined) return undefined;
    const text = value.trim();
    if (text === "") throw new CliUsageError(`--${name} takes a value`);
    return text;
  };
  const model = given("model");
  const effort = given("effort");
  const name = given("mode");
  let mode: string | undefined;
  if (name !== undefined) {
    const set = CHAT_MODES[agent];
    mode = chatModeNamed(agent, name);
    if (!mode) {
      const modes = local ? set.modes : set.modes.filter((m) => m !== set.dangerous);
      throw new CliUsageError(
        `${AGENT_NAMES[agent]} has no mode "${name}"; it has ${modes.join(", ")}`,
      );
    }
    if (!local && mode === set.dangerous) throw dangerousModeError(mode);
  }
  return {
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(mode !== undefined ? { mode } : {}),
  };
}

function dangerousModeError(mode: string): CliError {
  return new CliError(
    `${mode} lets every tool run without asking; only the user picks it, in the tab's mode menu`,
  );
}

export interface CallerMode {
  readonly agent: ChatAgent;
  readonly mode?: string;
}

export async function verifiedChatMode(ctx: CliContext): Promise<CallerMode | null> {
  const { workspaceId, tabId, verified } = ctx.caller;
  if (verified !== true) return null;
  const workspace = ctx.services.listWorkspaces().find((w) => w.id === workspaceId);
  if (!workspace || workspace.location.kind === "ssh") return null;
  return ctx.services.ui("chat.mode", { workspaceId, tabId }).catch(() => null);
}

export function logDelegation(
  ctx: CliContext,
  tabId: string,
  caller: CallerMode,
  mode?: string,
): void {
  const current =
    caller.mode && CHAT_MODES[caller.agent].modes.includes(caller.mode) ? ` (${caller.mode})` : "";
  const granted = mode === undefined ? "" : ` (${mode})`;
  log.info(
    `Delegated chat permission ${shortId(ctx.caller.tabId)}${current} → ${shortId(tabId)}${granted}`,
  );
}

export async function mayLoosen(
  ctx: CliContext,
  workspace: WorkspaceMeta,
  agent: ChatAgent,
  name: string,
  to: string,
  from?: string,
  signal?: AbortSignal,
  body?: string,
): Promise<CallerMode | undefined> {
  const dangerous = to === CHAT_MODES[agent].dangerous;
  if (!dangerous && (from === undefined || !loosens(agent, from, to))) return;
  const caller = await verifiedChatMode(ctx);
  const delegated = caller && grants(caller.agent, caller.mode, agent, to) ? caller : undefined;
  if (dangerous && !delegated) throw dangerousModeError(to);
  signal?.throwIfAborted();
  await mayExecute(
    ctx,
    workspace,
    {
      kind: "chatMode",
      detail: `${name} (${from} → ${to})`,
      ...(body ? { body } : {}),
      eachTime: true,
    },
    { level: sandboxLevel(agent, to), alwaysAsk: !delegated, skipWorkspacePolicy: true },
  );
  return delegated;
}

export async function readInstructionsFile(ctx: CliContext, file: string): Promise<string> {
  const where = callerPath(ctx, file);
  const data = await ctx.services.readFile(ctx.caller.workspaceId, where);
  if (data === null) throw new CliError(`no file ${where}`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(data, "base64"));
  } catch {
    throw new CliUsageError("the instructions file must be UTF-8 text");
  }
  return checkedInstructions(text);
}

export function checkedInstructions(text: string): string {
  if (text.length > INSTRUCTION_LIMIT)
    throw new CliUsageError(
      `instructions are limited to ${INSTRUCTION_LIMIT} characters per layer`,
    );
  if (!InstructionTextSchema.safeParse(text).success)
    throw new CliUsageError("the instructions file contains a null character");
  return text.trim() ? text : "";
}
