import i18next from "i18next";
import type { ChatAgent } from "../../../shared/sessions/task-agent";

import { conversationGone } from "./conversation-gone";

export const PROGRAM_EXITED = "the program exited";
export const TURN_FAILED = "the turn failed";

export function notFoundText(agent: ChatAgent): string {
  return `${agent} was not found where the workspace runs`;
}

const START_FAILED = "chat.start: ";
const EXITED = new RegExp(`^${PROGRAM_EXITED}(?: \\((?:code|signal) \\S+\\))?$`);

export const FAILURE = {
  programGone: "the program is gone",
  notRunning: "the program is not running",
  codexNotRunning: "Codex is not running",
  tabClosed: "the tab closed",
  tabGone: "that tab is gone",
  terminalClosed: "that terminal has closed",
  noConversation: "the tab has no conversation yet",
  noMessageId: "the message has no uuid yet",
  earlierNeeded: "Read earlier messages before using this point",
  remoteControlLate: "Remote Control was not changed in time",
  noTurn: "Codex has no running turn to interrupt",
  configUnconfirmed: "Codex did not confirm the config write",
  modeChanging: "Codex is already changing collaboration mode",
  modesMissing: "This Codex server does not offer Plan and Default modes",
  noThread: "Codex has no thread",
  threadChanged: "The Codex thread changed",
  threadBusy: "The source Codex thread is busy",
  waitForTurn: "Wait for the current turn, approvals and queued messages to finish",
  noHistory: "Codex has no history to fork",
  forkUnsupported: "This Codex version cannot fork at a turn boundary",
  notTurnEnd: "This message is not at a Codex turn boundary",
  notTurnStart: "This message is not at the start of a Codex turn",
  filesKept: "Codex conversation rewind cannot restore files",
} as const;

const FAILURE_KEYS: ReadonlyMap<string, string> = new Map(
  Object.entries(FAILURE).map(([name, text]) => [text, `chat.problem.${name}`]),
);

function commonKey(text: string): string | undefined {
  return conversationGone({ error: text }) ? "chat.phase.gone" : FAILURE_KEYS.get(text);
}

export function failureKey(agent: ChatAgent, text: string): string | undefined {
  const codex = agent === "codex";
  if (EXITED.test(text)) return codex ? "chat.notice.exited_codex" : "chat.notice.exited";
  if (text === notFoundText(agent)) return codex ? "chat.codex.not_found" : "chat.phase.not_found";
  if (text.startsWith(START_FAILED)) return codex ? "chat.codex.failed" : "chat.phase.failed";
  if (text === TURN_FAILED) return "chat.notice.error";
  return commonKey(text);
}

export function shownFailure(text: string, agent?: ChatAgent): string {
  const known = agent === undefined && EXITED.test(text) ? FAILURE.programGone : text;
  const key = agent ? failureKey(agent, text) : commonKey(known);
  return key ? i18next.t(`common:${key}`) : text;
}
