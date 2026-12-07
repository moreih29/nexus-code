import {
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../../packages/remote-protocol/src";
import type { RelaySender, TerminalOpener } from "../../../../shared/chat/relay";
import { profilesNamed, withProfileConnections } from "../../agent-profiles/connection-view";
import { applyRemoteControl } from "../../chat/remote-control";
import type { CliServices } from "../../cli/context";
import { openerOf } from "../../cli/sender";
import type { FsProvider } from "../../fs/bridge/provider";
import { folderIn } from "../files-real";
import { RpcFailure } from "../room";
import { SETTINGS_TIMEOUT_MS } from "./chat-config";

import { chatExecutionFailure, chatFailure } from "./chat-send";
import { tabOf, unavailable, workspaceOf } from "./common";

export async function newChat(
  services: CliServices,
  {
    workspaceId,
    agent,
    prompt,
    model,
    effort,
    permissionMode,
    profile,
    folder,
  }: RpcParams<"chat.new">,
  fs?: (workspaceId: string) => Promise<FsProvider>,
  relay?: RelaySender,
): Promise<RpcResult<"chat.new">> {
  const workspace = workspaceOf(services, workspaceId);
  if (!workspace) throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
  const cwd = folder
    ? await folderIn(
        fs ? await fs(workspaceId).catch(unavailable) : null,
        workspace.rootPath,
        folder,
      )
    : workspace.rootPath;
  const settings = {
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(permissionMode !== undefined ? { mode: permissionMode } : {}),
  };
  const openedBy = openerOf(relay);
  const opened = await services
    .ui(
      "chat.open",
      {
        workspaceId,
        agent,
        cwd,
        prompt: prompt ?? "",
        placement: { background: true },
        ...(Object.keys(settings).length > 0 ? { settings } : {}),
        ...(profile !== undefined ? { profile } : {}),
        ...(openedBy ? { openedBy } : {}),
        ...(relay ? { from: relay } : { user: true }),
      },
      SETTINGS_TIMEOUT_MS,
    )
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (/ has no profile /.test(message))
        throw new RpcFailure(RpcErrorCode.InvalidParams, message);
      return unavailable(error);
    });
  return { tabId: opened.tabId, ...(opened.error ? { error: opened.error } : {}) };
}

export async function listProfiles(
  services: CliServices,
  { agent, workspaceId, connection, profile }: RpcParams<"profiles.list">,
): Promise<RpcResult<"profiles.list">> {
  if (workspaceId !== undefined && !workspaceOf(services, workspaceId)) {
    throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
  }
  const { profiles } = await services
    .ui("chat.profiles", { ...(agent ? { agent } : {}), ...(workspaceId ? { workspaceId } : {}) })
    .catch(unavailable);
  const rows = profiles.map(({ id, name, agent, isDefault, workspaceDefault }) => ({
    id,
    name,
    agent,
    isDefault,
    workspaceDefault,
  }));
  if (!connection) return { profiles: rows };
  const chosen = profile === undefined ? rows : profilesNamed(rows, profile);
  return { profiles: await withProfileConnections(services.profileConnections, chosen) };
}

export async function renameChat(
  services: CliServices,
  { workspaceId, tabId, title, from }: RpcParams<"chat.rename">,
): Promise<RpcResult<"chat.rename">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  if (!from && !title.trim())
    throw new RpcFailure(RpcErrorCode.InvalidParams, "a title needs more than spaces");
  return services
    .ui(from ? "tab.rename" : "chat.rename", { workspaceId, tabId, title })
    .catch(unavailable);
}

export async function stopChatRun(
  services: CliServices,
  { workspaceId, tabId, runId }: RpcParams<"chat.stopRun">,
): Promise<RpcResult<"chat.stopRun">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  return { stopped: await services.claudeAgents.stop(workspaceId, tabId, runId) };
}

export async function stopChatTask(
  services: CliServices,
  { workspaceId, tabId, taskId }: RpcParams<"chat.stopTask">,
): Promise<RpcResult<"chat.stopTask">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  await services.ui("chat.stopTask", { workspaceId, tabId, taskId }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (/^no task /.test(message)) throw new RpcFailure(RpcErrorCode.NotFound, message);
    return unavailable(error);
  });
  return {};
}

export async function rewindChat(
  services: CliServices,
  { workspaceId, tabId, itemKey, files }: RpcParams<"chat.rewind">,
): Promise<RpcResult<"chat.rewind">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  await services.ui("chat.rewind", { workspaceId, tabId, itemKey, files }).catch(chatFailure);
  return {};
}

export async function forkChat(
  services: CliServices,
  { workspaceId, tabId, itemKey }: RpcParams<"chat.fork">,
  openedBy?: TerminalOpener,
): Promise<RpcResult<"chat.fork">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  return services
    .ui("chat.fork", {
      workspaceId,
      tabId,
      ...(itemKey ? { itemKey } : {}),
      ...(openedBy ? { openedBy } : {}),
    })
    .catch(chatFailure);
}

export async function backgroundChatTool(
  services: CliServices,
  { workspaceId, tabId, toolUseId }: RpcParams<"chat.background">,
): Promise<RpcResult<"chat.background">> {
  await tabOf(services, workspaceId, tabId, ["claude"]);
  await services.ui("chat.background", { workspaceId, tabId, toolUseId }).catch(chatFailure);
  return {};
}

export async function setChatRemoteControl(
  services: CliServices,
  { workspaceId, tabId, enabled }: RpcParams<"chat.remoteControl">,
): Promise<RpcResult<"chat.remoteControl">> {
  await tabOf(services, workspaceId, tabId, ["claude"]);
  return applyRemoteControl(services, { workspaceId, tabId }, enabled).catch(chatExecutionFailure);
}

export async function workChatConfig(
  services: CliServices,
  params: RpcParams<"chat.config">,
): Promise<RpcResult<"chat.config">> {
  await tabOf(services, params.workspaceId, params.tabId, ["claude", "codex"]);
  return services.ui("chat.config", params, SETTINGS_TIMEOUT_MS).catch(chatFailure);
}

export async function workChatMcp(
  services: CliServices,
  params: RpcParams<"chat.mcp">,
): Promise<RpcResult<"chat.mcp">> {
  await tabOf(services, params.workspaceId, params.tabId, ["claude"]);
  return services.ui("chat.mcp", params, SETTINGS_TIMEOUT_MS).catch(chatFailure);
}

export async function resumeChat(
  services: CliServices,
  { workspaceId, agent, sessionId, tabId, from }: RpcParams<"chat.resume">,
  openedBy?: TerminalOpener,
): Promise<RpcResult<"chat.resume">> {
  if (!workspaceOf(services, workspaceId)) {
    throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
  }
  if (tabId) await tabOf(services, workspaceId, tabId, [agent]);
  return services
    .ui("chat.resume", {
      workspaceId,
      agent,
      sessionId,
      ...(tabId ? { tabId } : {}),
      ...(from ? { emptyOnly: true } : {}),
      ...(openedBy ? { openedBy } : {}),
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (/^no conversation /.test(message)) throw new RpcFailure(RpcErrorCode.NotFound, message);
      return unavailable(error);
    });
}

export async function closeChat(
  services: CliServices,
  { workspaceId, tabId }: RpcParams<"chat.close">,
): Promise<RpcResult<"chat.close">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  await services.ui("tab.close", { workspaceId, tabId, force: false }).catch(unavailable);
  return {};
}
