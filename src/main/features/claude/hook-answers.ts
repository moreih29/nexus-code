import type { PermissionAnswer } from "../../../shared/claude/activity";
import type { HookResponse } from "../../../shared/claude/status";
import { broadcast } from "../../infra/ipc-router/index";
import {
  keepShownNotification,
  showDesktopNotification,
} from "../../infra/platform/desktop-notifications";
import { type HookChannelProvider, type HookHandlerDeps, log } from "./hook-support";
import type { AnsweredAsk, HookAnswerResult } from "./permission-asks";
import { MAIN_AGENT, type PermissionDialogs } from "./permission-dialogs";

export function fireOsNotification(
  workspaceId: string,
  tabId: string,
  title: string,
  body: string,
  deps: HookHandlerDeps,
): void {
  if (deps.notificationsEnabled !== undefined && !deps.notificationsEnabled()) {
    return;
  }

  const broadcastFn = deps.broadcastFn ?? broadcast;
  const NotificationCtor =
    deps.electronNotificationCtor ??
    (require("electron") as typeof import("electron")).Notification;

  showDesktopNotification(() => {
    const n = new NotificationCtor({ title, body });
    n.on("click", () => {
      deps.focusMainWindow?.();
      deps.connectWorkspace?.(workspaceId)?.catch((err: unknown) => {
        log.warn(`connectWorkspace failed: ${(err as Error).message}`);
      });
      broadcastFn("pty", "notificationClick", { workspaceId, tabId });
    });
    keepShownNotification(n);
    n.show();
  });
}

export function afterAnswer(
  ask: AnsweredAsk,
  answer: PermissionAnswer,
  deps: HookHandlerDeps,
  dialogs: PermissionDialogs,
): void {
  const { workspaceId, tabId, agent, call } = ask;
  const key = `${workspaceId}:${tabId}`;
  const stops = answer === "denyStop";
  deps.activity?.noteAnswered(
    workspaceId,
    tabId,
    agent === MAIN_AGENT ? undefined : agent,
    ask.tool,
    ask.target,
    answer === "deny" || stops,
  );
  const closed = stops ? dialogs.closeAgent(key, MAIN_AGENT) : dialogs.closeCall(key, agent, call);
  if (stops) dialogs.setUnder(key, { status: "idle" });
  if (!closed) return;
  const under = dialogs.takeUnder(key);
  if (under) deps.broker.set(workspaceId, tabId, under.status, under.message);
}

export function afterTerminalAnswer(
  ask: AnsweredAsk,
  deps: HookHandlerDeps,
  dialogs: PermissionDialogs,
): void {
  const { workspaceId, tabId, agent, call } = ask;
  const key = `${workspaceId}:${tabId}`;
  deps.activity?.noteAnswered(
    workspaceId,
    tabId,
    agent === MAIN_AGENT ? undefined : agent,
    ask.tool,
    ask.target,
    false,
  );
  if (!dialogs.closeCall(key, agent, call)) return;
  const under = dialogs.takeUnder(key);
  if (under) deps.broker.set(workspaceId, tabId, under.status, under.message);
}

export function afterTerminalDismiss(
  ask: AnsweredAsk,
  deps: HookHandlerDeps,
  dialogs: PermissionDialogs,
): void {
  const { workspaceId, tabId, agent, call } = ask;
  const key = `${workspaceId}:${tabId}`;
  deps.activity?.noteAnswered(
    workspaceId,
    tabId,
    agent === MAIN_AGENT ? undefined : agent,
    ask.tool,
    ask.target,
    true,
  );
  if (agent !== MAIN_AGENT) {
    if (!dialogs.closeCall(key, agent, call)) return;
    const under = dialogs.takeUnder(key);
    if (under) deps.broker.set(workspaceId, tabId, under.status, under.message);
    return;
  }
  dialogs.closeAgent(key, MAIN_AGENT);
  if (dialogs.isOpen(key)) {
    dialogs.setUnder(key, { status: "idle" });
    return;
  }
  dialogs.clear(key);
  const status = deps.broker.get(workspaceId, tabId)?.status;
  if (status === "running" || status === "permissionPending") {
    deps.broker.set(workspaceId, tabId, "idle");
  }
}

export function afterChatAnswer(
  workspaceId: string,
  tabId: string,
  stopped: boolean,
  deps: HookHandlerDeps,
  dialogs: PermissionDialogs,
): void {
  const key = `${workspaceId}:${tabId}`;
  if (!dialogs.closeAll(key)) return;
  if (stopped) dialogs.setUnder(key, { status: "idle" });
  const under = dialogs.takeUnder(key);
  if (under) deps.broker.set(workspaceId, tabId, under.status, under.message);
}

export async function respondHook(
  channelProvider: HookChannelProvider,
  workspaceId: string,
  hookId: string,
  response: HookResponse,
): Promise<void> {
  await answerHook(channelProvider, workspaceId, hookId, response);
}

export async function answerHook(
  channelProvider: HookChannelProvider,
  workspaceId: string,
  hookId: string,
  response: HookResponse,
): Promise<HookAnswerResult> {
  try {
    const channel = await channelProvider.tryGetAgentChannel(workspaceId);
    if (!channel) {
      log.warn(`respondHook: channel not found for workspace=${workspaceId}`);
      return "unavailable";
    }
    await channel.call("claude.respondHook", { hookId, response });
    return "answered";
  } catch (err) {
    log.warn(`respondHook failed for hookId=${hookId}: ${(err as Error).message}`);
    return (err as { code?: string } | null)?.code === "server.request-failed"
      ? "gone"
      : "unavailable";
  }
}
