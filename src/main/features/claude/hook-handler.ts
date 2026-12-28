import {
  type ClaudeStatus,
  HookGoneSchema,
  HookRequestSchema,
} from "../../../shared/claude/status";
import { tryGetMainT } from "../../i18n";
import {
  afterAnswer,
  afterChatAnswer,
  afterTerminalAnswer,
  afterTerminalDismiss,
  fireOsNotification,
  respondHook,
} from "./hook-answers";
import {
  extractAgentId,
  extractFailure,
  extractNotificationMessage,
  extractPrompt,
  extractPromptId,
  extractToolName,
  type HookHandlerDeps,
  isIdleNotification,
  isInformationalNotification,
  isPermissionNotification,
  log,
  PRINT_FRAMES,
  PRINT_WATCH,
  sessionStartSource,
  TURN_HOOKS,
  toolCall,
} from "./hook-support";
import { handlePermissionRequest } from "./permission";
import { MAIN_AGENT, PermissionDialogs } from "./permission-dialogs";
import { TurnOrder } from "./turn-order";

async function handleHookEvent(
  payload: unknown,
  deps: HookHandlerDeps,
  turns: TurnOrder,
  dialogs: PermissionDialogs,
): Promise<void> {
  const parsed = HookRequestSchema.safeParse(payload);
  if (!parsed.success) return;

  const { hookId, workspaceId, tabId, subcommand } = parsed.data;
  const hookPayload = parsed.data.payload;

  const { broker } = deps;

  if (subcommand === PRINT_WATCH) {
    const runId = (hookPayload as { run_id?: unknown } | undefined)?.run_id;
    if (typeof runId === "string") deps.activity?.notePrintWatch(workspaceId, tabId, runId, hookId);
    return;
  }
  if (PRINT_FRAMES.has(subcommand)) {
    deps.activity?.notePrint(workspaceId, tabId, subcommand, hookPayload);
    await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
    return;
  }

  if (
    TURN_HOOKS.has(subcommand) &&
    turns.isStale(workspaceId, tabId, subcommand, extractPromptId(hookPayload))
  ) {
    log.info(`dropped ${subcommand} of a finished turn: workspace=${workspaceId} tab=${tabId}`);
    const response =
      subcommand === "permission-request" ? handlePermissionRequest() : { exitCode: 0 };
    await respondHook(deps.channelProvider, workspaceId, hookId, response);
    return;
  }

  deps.activity?.noteHook(workspaceId, tabId, subcommand, hookPayload, parsed.data.agentMessages);

  const focused = deps.getFocusedWindow();
  const isAppFocused = focused !== null && !focused.isMinimized();
  const isViewingThisTab = isAppFocused && deps.activeContext.isActive(workspaceId, tabId);
  const t = tryGetMainT();
  const workspaceName =
    deps.workspaceManager.getName(workspaceId) ??
    (t ? t("common:claudeNotification.terminalFallback") : "Terminal");

  const key = `${workspaceId}:${tabId}`;
  const agent = extractAgentId(hookPayload);
  if (broker.get(workspaceId, tabId)?.status !== "permissionPending") dialogs.clear(key);

  const setState = (status: ClaudeStatus, message?: string, prompt?: string | null) => {
    if (!dialogs.isOpen(key)) {
      dialogs.clear(key);
      broker.set(workspaceId, tabId, status, message, prompt);
      return;
    }
    dialogs.setUnder(key, { status, message });
    if (prompt !== undefined) {
      const notice = broker.get(workspaceId, tabId)?.notice;
      broker.set(workspaceId, tabId, "permissionPending", notice, prompt);
    }
  };

  const afterClose = () => {
    const under = dialogs.takeUnder(key);
    if (!under) return;
    if (isViewingThisTab && under.status === "completed") {
      broker.set(workspaceId, tabId, "idle", under.message);
    } else if (isViewingThisTab && under.status === "needsInput") {
      broker.set(workspaceId, tabId, "idle");
    } else {
      broker.set(workspaceId, tabId, under.status, under.message);
    }
  };

  switch (subcommand) {
    case "session-start": {
      if (sessionStartSource(hookPayload) !== "compact") {
        dialogs.clear(key);
        broker.set(workspaceId, tabId, "idle", undefined, null);
      }
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    case "user-prompt-submit": {
      dialogs.closeAgent(key, MAIN_AGENT);
      setState("running", undefined, extractPrompt(hookPayload));
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    case "pre-tool-use": {
      const closed = dialogs.closeOthers(key, agent, toolCall(hookPayload));
      if (agent === MAIN_AGENT) setState("running");
      else if (closed) afterClose();
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    case "notification": {
      const message = extractNotificationMessage(hookPayload);
      if (isPermissionNotification(hookPayload)) {
        const current = broker.get(workspaceId, tabId)?.status;
        if (current !== "permissionPending") {
          dialogs.open(key, MAIN_AGENT, undefined, { status: current ?? "running" });
          broker.set(workspaceId, tabId, "permissionPending", message);
          if (!isViewingThisTab) {
            const title = `[${workspaceName}] ${t ? t("common:claudeNotification.permissionRequired") : "Permission Required"}`;
            const body =
              message ??
              (t ? t("common:claudeNotification.needsPermission") : "Claude needs permission");
            fireOsNotification(workspaceId, tabId, title, body, deps);
          }
        }
        await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
        break;
      }
      if (isInformationalNotification(hookPayload)) {
        if (!isViewingThisTab && message) {
          fireOsNotification(workspaceId, tabId, `[${workspaceName}] Claude`, message, deps);
        }
        await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
        break;
      }
      const alreadyRead =
        isIdleNotification(hookPayload) && broker.get(workspaceId, tabId)?.status === "idle";
      if (alreadyRead) {
        await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
        break;
      }
      dialogs.clear(key);
      if (isViewingThisTab) {
        broker.set(workspaceId, tabId, "idle");
      } else {
        broker.set(workspaceId, tabId, "needsInput", message);
        const title = `[${workspaceName}] Claude`;
        const body =
          message ?? (t ? t("common:claudeNotification.needsAttention") : "Needs your attention");
        fireOsNotification(workspaceId, tabId, title, body, deps);
      }
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    case "permission-request": {
      const toolName = extractToolName(hookPayload);
      const message = toolName
        ? t
          ? t("common:claudeNotification.needsPermissionTool", { tool: toolName })
          : `Claude needs permission: ${toolName}`
        : t
          ? t("common:claudeNotification.needsPermission")
          : "Claude needs permission";
      const current = broker.get(workspaceId, tabId)?.status;
      dialogs.open(key, agent, toolCall(hookPayload), {
        status: current === undefined || current === "permissionPending" ? "running" : current,
      });
      broker.set(workspaceId, tabId, "permissionPending", message);

      if (!isViewingThisTab) {
        const title = `[${workspaceName}] ${t ? t("common:claudeNotification.permissionRequired") : "Permission Required"}`;
        fireOsNotification(workspaceId, tabId, title, message, deps);
      }

      if (deps.asks && !parsed.data.print) {
        deps.asks.hold(workspaceId, tabId, hookId, agent, toolCall(hookPayload), hookPayload);
      } else {
        await respondHook(deps.channelProvider, workspaceId, hookId, handlePermissionRequest());
      }
      break;
    }

    case "stop": {
      const assistantText = parsed.data.assistantText;
      const answer = assistantText ?? "";

      dialogs.closeAgent(key, MAIN_AGENT);
      if (isViewingThisTab) {
        setState("idle", answer);
      } else {
        setState("completed", answer);
        const title = `[${workspaceName}] Claude`;
        const body =
          assistantText !== undefined && assistantText !== ""
            ? assistantText
            : t
              ? t("common:claudeNotification.responseComplete")
              : "Response complete";
        fireOsNotification(workspaceId, tabId, title, body, deps);
      }
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    case "stop-failure": {
      const failure = extractFailure(hookPayload);
      const message =
        failure ?? (t ? t("common:claudeNotification.turnFailed") : "Claude stopped on an error");
      dialogs.closeAgent(key, MAIN_AGENT);
      setState("error", message);
      if (!isViewingThisTab) {
        fireOsNotification(workspaceId, tabId, `[${workspaceName}] Claude`, message, deps);
      }
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    case "post-tool-use":
    case "post-tool-use-failure": {
      if (dialogs.closeCall(key, agent, toolCall(hookPayload))) afterClose();
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    case "subagent-start": {
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    case "subagent-stop": {
      if (dialogs.closeAgent(key, agent)) afterClose();
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    case "session-end": {
      turns.end(workspaceId, tabId);
      dialogs.clear(key);
      broker.clear(workspaceId, tabId);
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
    }

    default:
      await respondHook(deps.channelProvider, workspaceId, hookId, { exitCode: 0 });
      break;
  }

  deps.asks?.retain(workspaceId, tabId, (asker, call) => dialogs.isOpenFor(key, asker, call));
}

export function registerHookHandler(
  deps: HookHandlerDeps,
  turns = new TurnOrder(),
  dialogs = new PermissionDialogs(),
): () => void {
  const offHook = deps.agentHost.on("claude.hook", (payload) => {
    handleHookEvent(payload, deps, turns, dialogs).catch((err: unknown) => {
      log.warn(`handleHookEvent error: ${(err as Error).message}`);
    });
  });
  const offGone = deps.agentHost.on("claude.hookGone", (payload) => {
    const parsed = HookGoneSchema.safeParse(payload);
    if (!parsed.success) return;
    const { hookId, workspaceId, tabId, subcommand } = parsed.data;
    if (subcommand === PRINT_WATCH) {
      deps.activity?.notePrint(workspaceId, tabId, "print-gone", parsed.data.payload);
      return;
    }
    deps.asks?.gone(hookId);
  });
  const offAnswered = deps.asks?.onAnswered((ask, answer) => {
    afterAnswer(ask, answer, deps, dialogs);
  });
  const offTerminal = deps.asks?.onAnsweredInTerminal((ask) => {
    afterTerminalAnswer(ask, deps, dialogs);
  });
  const offDismissed = deps.asks?.onDismissedInTerminal((ask) => {
    afterTerminalDismiss(ask, deps, dialogs);
  });
  const offChat = deps.chatAnswers?.onAnswered((workspaceId, tabId, stopped) => {
    afterChatAnswer(workspaceId, tabId, stopped, deps, dialogs);
  });
  return () => {
    offHook();
    offGone();
    offAnswered?.();
    offTerminal?.();
    offDismissed?.();
    offChat?.();
  };
}
