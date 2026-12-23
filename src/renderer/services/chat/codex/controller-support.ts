import { relaySenderOf, withoutRelayHeader } from "../../../../shared/chat/relay";
import { createLogger } from "../../../../shared/log/renderer";
import type { ChatChosen, CodexFork } from "../../../../shared/types/layout";
import { cutText } from "../../../../shared/util/cut-text";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import type { AgentHooks, AgentTarget, PermissionAnswer } from "../controller/support";
import type { ChatLine } from "../model";
import type { ListedSession } from "../sessions";
import { compareVersions } from "../versions";
import { CODEX_HISTORY_VERSION } from "./history";
import type { CodexMode, CodexModel } from "./model";

export const log = createLogger("codex");

export const MIN_CODEX_VERSION = CODEX_HISTORY_VERSION;

export const REQUEST_TIMEOUT_MS = 30_000;
export const RESUME_TIMEOUT_MS = 180_000;

export const HISTORY_MUTATIONS = new Set([
  "thread/fork",
  "thread/delete",
  "thread/archive",
  "thread/unarchive",
  "thread/name/set",
  "turn/start",
  "turn/steer",
]);
const MAX_SUGGESTIONS = 50;

export const SUPPORTED = new Set(["apply_flag_settings", "file_suggestions"]);

export const MODE_SETTINGS: Record<CodexMode, { approvalPolicy: string; sandboxPolicy: object }> = {
  readOnly: {
    approvalPolicy: "on-request",
    sandboxPolicy: { type: "readOnly", networkAccess: false },
  },
  auto: {
    approvalPolicy: "on-request",
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    },
  },
  fullAccess: { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } },
};

export const UNSUPPORTED = { code: -32601, message: "NexusCode does not answer this request" };

export interface CodexTabTarget extends AgentTarget {
  threadId?: string;
  fork?: CodexFork;
}

export interface CodexTabHooks extends AgentHooks<CodexModel> {
  onThread?: (threadId: string, temporary?: boolean) => void;
}

export function turnIdOf(result: Record<string, unknown>): string | undefined {
  const turn = result.turn;
  const id =
    turn && typeof turn === "object" ? (turn as Record<string, unknown>).id : result.turnId;
  return typeof id === "string" ? id : undefined;
}

export function requireThreadId(result: Record<string, unknown>, expected?: string): string {
  const id = (result.thread as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !id || (expected !== undefined && id !== expected)) {
    throw new Error("Codex did not return the requested thread");
  }
  return id;
}

export class CodexReplyError extends Error {}

export class CodexForkedHistoryError extends Error {}

export const FORKED_HISTORY_REFUSAL = "forked history still references it";

const SANDBOX_MODES: Record<CodexMode, string> = {
  readOnly: "read-only",
  auto: "workspace-write",
  fullAccess: "danger-full-access",
};

export const CARD_REQUESTS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "item/tool/requestUserInput",
]);

export interface CodexPicks {
  model?: string;
  effort?: string;
  mode?: CodexMode;
}

export function picksFrom(chosen: ChatChosen | undefined): CodexPicks {
  return {
    ...(chosen?.model ? { model: chosen.model } : {}),
    ...(chosen?.effort ? { effort: chosen.effort } : {}),
  };
}

export function picksOf(model: CodexModel): CodexPicks {
  const { permissionMode } = model;
  return {
    ...(model.model ? { model: model.model } : {}),
    ...(model.effort ? { effort: model.effort } : {}),
    ...(permissionMode && permissionMode in MODE_SETTINGS
      ? { mode: permissionMode as CodexMode }
      : {}),
  };
}

export function threadStartParams(
  target: CodexTabTarget,
  picks: CodexPicks,
): Record<string, unknown> {
  return {
    cwd: target.cwd,
    ...(picks.effort ? { config: { model_reasoning_effort: picks.effort } } : {}),
    ...(picks.model ? { model: picks.model } : {}),
    ...(picks.mode
      ? {
          approvalPolicy: MODE_SETTINGS[picks.mode].approvalPolicy,
          sandbox: SANDBOX_MODES[picks.mode],
        }
      : {}),
  };
}

const IN_GIT = /(^|[\\/])\.git([\\/]|$)/;

export function suggestedPaths(files: unknown): string[] {
  if (!Array.isArray(files)) return [];
  return files
    .flatMap((raw) => {
      const path = (raw as { path?: unknown } | null)?.path;
      return typeof path === "string" && path && !IN_GIT.test(path) ? [path] : [];
    })
    .slice(0, MAX_SUGGESTIONS);
}

export function answerOf(
  method: string,
  params: Record<string, unknown>,
  answer: PermissionAnswer,
): Record<string, unknown> {
  switch (method) {
    case "item/permissions/requestApproval": {
      const allowed = answer.kind === "allow" || answer.kind === "allow-always";
      return {
        permissions: allowed ? (params.permissions ?? {}) : {},
        scope: answer.kind === "allow-always" ? "session" : "turn",
      };
    }
    case "item/tool/requestUserInput": {
      if (answer.kind !== "allow") return { answers: {} };
      const given = (answer.updatedInput?.answers ?? {}) as Record<string, unknown>;
      const questions = (Array.isArray(params.questions) ? params.questions : []) as {
        id?: unknown;
        question?: unknown;
      }[];
      const answers = questions.flatMap((q) => {
        if (typeof q?.id !== "string") return [];
        let text = Object.hasOwn(given, q.id) ? given[q.id] : undefined;
        if (
          text === undefined &&
          typeof q.question === "string" &&
          Object.hasOwn(given, q.question)
        ) {
          if (questions.some((other) => other !== q && other?.question === q.question)) {
            throw new Error("Questions with the same text need answers keyed by question ID");
          }
          text = given[q.question];
        }
        return typeof text === "string" && text ? [[q.id, { answers: [text] }]] : [];
      });
      return { answers: Object.fromEntries(answers) };
    }
  }
  switch (answer.kind) {
    case "allow":
      return { decision: "accept" };
    case "allow-always":
      return { decision: "acceptForSession" };
    case "deny":
      return { decision: "decline" };
    case "deny-stop":
      return { decision: "cancel" };
  }
}

export function liveCodexResultThread(line: ChatLine): string | undefined {
  if (line.replay || line.dir !== "out") return;
  const message = line.message as { method?: string; params?: { threadId?: string } };
  if (message?.method === "turn/completed") return message.params?.threadId;
}

export function startCodex(args: {
  workspaceId: string;
  tabId: string;
  cwd: string;
  resetLog?: boolean;
  connectionChanged?: boolean;
  profileId?: string;
}) {
  return ipcCallResult("chat", "codexStart", args).then(unwrapIpcResult);
}

export function isSupportedCodex(version: string | null | undefined): boolean {
  return !version || compareVersions(version, MIN_CODEX_VERSION) >= 0;
}

export const THREAD_LIST_LIMIT = 50;
export const THREAD_LIST_PAGES = 6;

export function threadsOf(
  data: unknown,
  agentOpened: readonly string[] = [],
): Omit<ListedSession, "profileId">[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((raw) => {
    const thread = (raw ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const id = text(thread.id);
    const preview = text(
      typeof thread.preview === "string" ? withoutRelayHeader(thread.preview) : undefined,
    );
    const opener =
      typeof thread.preview === "string" ? relaySenderOf(thread.preview.trimStart()) : undefined;
    const name = text(thread.name);
    const title = name ?? preview;
    if (!id || !title) return [];
    const branch = text((thread.gitInfo as { branch?: unknown } | null)?.branch);
    const updated = typeof thread.updatedAt === "number" ? thread.updatedAt : 0;
    const path = text(thread.path);
    return [
      {
        sessionId: id,
        title: cutText(title.split("\n")[0], 200),
        ...(preview ? { firstPrompt: preview } : {}),
        ...(!name && ((opener && opener.kind !== "app") || agentOpened.includes(id))
          ? { openedByAgent: true }
          : {}),
        ...(branch ? { gitBranch: branch } : {}),
        lastModified: updated * 1000,
        ...(path ? { path } : {}),
      },
    ];
  });
}
