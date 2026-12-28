import i18next from "i18next";
import { profilesOf } from "../../../shared/agent-profiles/profiles";
import type { CliChatSettings } from "../../../shared/cli/ui";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import { useAgentProfilesStore } from "../../state/stores/agent-profiles";
import type { AgentTabController } from "../chat/agent-tab";
import { borrowedClaudeModels, useClaudeModelCatalog } from "../chat/claude/model-catalog";
import { FAILURE } from "../chat/failure-text";
import type { ChatModel } from "../chat/model";
import type { ModelPickerContext } from "../chat/model-picker";
import { chatKey, useChatStore } from "../chat/store";
import { cliProfileName } from "../remote/profile-name";
import { type ChatSettingsPlan, chatChoicesOf, planChatSettings } from "./chat-settings";
import { UiRequestError } from "./handler";

export function placeOf(runId: string | undefined): string {
  return runId === undefined ? "tab" : "run";
}

const READY_TIMEOUT_MS = 30_000;

export function modelPickerContextOf(
  target: AgentTabController,
  model: ChatModel,
): ModelPickerContext | undefined {
  if (target.agent !== "claude") return undefined;
  const { controller } = target;
  return {
    profileDefault: controller.claudeProfileDefaultModel,
    defaultLabel: i18next.t("settings:profiles.connection.default"),
    fallbackModels: model.init?.models.length
      ? undefined
      : borrowedClaudeModels(
          useClaudeModelCatalog.getState(),
          controller.modelCatalogKey,
          controller.key,
        ),
  };
}

export function whenReady(
  workspaceId: string,
  tabId: string,
  agent: AgentTabController["agent"],
  allowMissingInit = false,
): Promise<void> {
  const key = chatKey(workspaceId, tabId);
  const check = (): boolean | Error => {
    const chat = useChatStore.getState().tabs[key];
    if (!chat) return new UiRequestError(FAILURE.tabGone);
    const { phase, model } = chat;
    if (phase === "held") return new UiRequestError("its workspace's connection dropped");
    const told = agent === "claude" || model.model !== undefined;
    const initialized = model.init || (allowMissingInit && agent === "claude" && phase === "ready");
    if (model.process === "running" && initialized && told) return true;
    if (phase === "failed" || phase === "not-found") {
      return new UiRequestError(`its program did not start${chat.error ? `: ${chat.error}` : ""}`);
    }
    if (model.process === "exited" || phase === "ended") {
      return new UiRequestError(
        "its program is not running; a message (chat send) starts it again",
      );
    }
    return false;
  };
  const now = check();
  if (now === true) return Promise.resolve();
  if (now instanceof Error) return Promise.reject(now);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new UiRequestError("its program took too long to start"));
    }, READY_TIMEOUT_MS);
    const stop = useChatStore.subscribe(() => {
      const next = check();
      if (next === false) return;
      clearTimeout(timer);
      stop();
      if (next === true) resolve();
      else reject(next);
    });
  });
}

const SHOWN_TIMEOUT_MS = 5_000;

function whenShown(
  workspaceId: string,
  tabId: string,
  target: AgentTabController,
  plan: ChatSettingsPlan,
): Promise<void> {
  const key = chatKey(workspaceId, tabId);
  const { agent, controller } = target;
  const profileDefault =
    plan.model === "default" && agent === "claude"
      ? controller.claudeProfileDefaultModel
      : undefined;
  const shown = (): boolean => {
    const chat = useChatStore.getState().tabs[key];
    if (!chat) return true;
    const now = chatChoicesOf(agent, chat.model, modelPickerContextOf(target, chat.model));
    return (
      (plan.model === undefined || now.model === plan.model || now.model === profileDefault) &&
      (plan.effort === undefined || now.effort === plan.effort) &&
      (plan.mode === undefined || now.mode === plan.mode)
    );
  };
  if (shown()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(done, SHOWN_TIMEOUT_MS);
    const stop = useChatStore.subscribe(() => {
      if (shown()) done();
    });
  });
}

export async function applySettings(
  workspaceId: string,
  tabId: string,
  target: AgentTabController,
  wanted: CliChatSettings,
  {
    allowDangerousMode = false,
    expectedMode,
    confirmMode = false,
  }: { allowDangerousMode?: boolean; expectedMode?: string; confirmMode?: boolean } = {},
): Promise<void> {
  const { agent, controller } = target;
  await whenReady(workspaceId, tabId, agent, true);
  const currentTab = () => {
    const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
    if (!chat) throw new UiRequestError(FAILURE.tabGone);
    if (
      wanted.mode !== undefined &&
      expectedMode !== undefined &&
      chatChoicesOf(agent, chat.model).mode !== expectedMode
    ) {
      throw new UiRequestError("the tab's permission mode changed; run the command again");
    }
    return chat;
  };
  const chat = currentTab();
  let plan: ChatSettingsPlan;
  try {
    plan = planChatSettings(
      agent,
      chat.model,
      wanted,
      controller.supports("apply_flag_settings"),
      allowDangerousMode,
      modelPickerContextOf(target, chat.model),
    );
  } catch (err) {
    throw new UiRequestError((err as Error).message);
  }
  if (plan.model !== undefined) await controller.setModel(plan.model);
  if (plan.effort !== undefined) await controller.setEffort(plan.effort);
  if (plan.mode !== undefined) {
    currentTab();
    const applied = await controller.setPermissionMode(plan.mode);
    if (
      confirmMode &&
      typeof applied === "object" &&
      applied !== null &&
      "mode" in applied &&
      typeof applied.mode === "string" &&
      applied.mode !== "" &&
      applied.mode !== plan.mode
    ) {
      throw new UiRequestError(
        i18next.t("errors:chat.permissionModeMismatch", {
          requested: plan.mode,
          applied: applied.mode,
        }),
      );
    }
  }
  await whenShown(workspaceId, tabId, target, plan);
}

export function profileNamed(agent: ChatAgent, name: string): string {
  const profiles = profilesOf(useAgentProfilesStore.getState().config, agent);
  const selector = name.trim();
  const exact = profiles.find((p) => p.id === selector);
  if (exact) return exact.id;
  const wanted = selector.toLowerCase();
  const id = profiles.find((p) => p.id.toLowerCase() === wanted);
  if (id) return id.id;
  const [match, ...others] = profiles.filter((p) => cliProfileName(p).toLowerCase() === wanted);
  if (others.length > 0) {
    throw new UiRequestError(i18next.t("errors:chat.ambiguousProfile", { name }));
  }
  if (match) return match.id;
  const names = profiles.map(cliProfileName).join(", ");
  throw new UiRequestError(`${agent} has no profile "${name}"; it has ${names}`);
}

export const hasSettings = (settings: CliChatSettings | undefined): settings is CliChatSettings =>
  settings !== undefined &&
  (settings.model !== undefined || settings.effort !== undefined || settings.mode !== undefined);
