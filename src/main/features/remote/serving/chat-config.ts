import { posix, win32 } from "node:path";
import {
  MAX_FILE_SUGGESTIONS,
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../../packages/remote-protocol/src";
import type { RelaySender } from "../../../../shared/chat/relay";
import type { CliChatChoices } from "../../../../shared/cli/ui";
import { CHAT_MODES, chatModeNamed } from "../../../../shared/sessions/chat-modes";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { tryGetMainT } from "../../../i18n";
import { applyRemoteControl, remoteControlCommand } from "../../chat/remote-control";
import type { CliServices } from "../../cli/context";
import { namesNetworkPath } from "../files-paths";
import { type FolderSystem, folderToAdd, SYSTEM_FOLDERS } from "../folders";
import { RpcFailure } from "../room";
import { chatExecutionFailure, chatFailure, sendChat } from "./chat-send";
import { tabOf, unavailable, workspaceOf } from "./common";

export function settingsOf(choices: CliChatChoices): RpcResult<"chat.settings"> {
  const set = CHAT_MODES[choices.agent];
  const t = tryGetMainT();
  return {
    agent: choices.agent,
    model: choices.model,
    effort: choices.effort,
    permissionMode: choices.mode,
    options: {
      models: choices.models.map((m) => ({ id: m.value, label: m.name })),
      efforts: [...choices.efforts],
      modes: set.modes.map((id) => ({
        id,
        label: t ? String(t(`common:${set.prefix}.${id}`)) : id,
        ...(id === set.dangerous ? { dangerous: true } : {}),
      })),
    },
  };
}

export async function chatSettings(
  services: CliServices,
  { workspaceId, tabId }: RpcParams<"chat.settings">,
): Promise<RpcResult<"chat.settings">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  const choices = await services
    .ui("chat.settings", { workspaceId, tabId, settings: {} })
    .catch(unavailable);
  return settingsOf(choices);
}

export async function configureChat(
  services: CliServices,
  { workspaceId, tabId, model, effort, permissionMode }: RpcParams<"chat.configure">,
  byAgent = false,
  expectedMode?: string,
): Promise<RpcResult<"chat.configure">> {
  const tab = await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  const settings = {
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(permissionMode !== undefined ? { mode: permissionMode } : {}),
  };
  if (permissionMode !== undefined) {
    const set = CHAT_MODES[tab.type as ChatAgent];
    if (chatModeNamed(tab.type as ChatAgent, permissionMode) === set.dangerous) {
      const now = await services
        .ui("chat.settings", { workspaceId, tabId, settings: {} })
        .catch(unavailable);
      if (now.dangerousBlocked) {
        throw new RpcFailure(
          RpcErrorCode.Forbidden,
          `${set.dangerous} is turned off on this computer: ${now.dangerousBlocked}`,
        );
      }
    }
  }
  const choices = await services
    .ui(
      "chat.settings",
      { workspaceId, tabId, settings, ...(byAgent ? { expectedMode } : { user: true }) },
      SETTINGS_TIMEOUT_MS,
    )
    .catch(unavailable);
  return settingsOf(choices);
}

export const SETTINGS_TIMEOUT_MS = 60_000;

export async function chatCommands(
  services: CliServices,
  { workspaceId, tabId }: RpcParams<"chat.commands">,
): Promise<RpcResult<"chat.commands">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  return services.ui("chat.commands", { workspaceId, tabId }).catch(unavailable);
}

function leavesForNetwork(base: string, rest: string): boolean {
  return [posix, win32].some((style) => {
    const key = (p: string) => (style === win32 ? p.toLowerCase() : p);
    const outer = key(style.normalize(base));
    const joined = style.normalize(`${base}${style.sep}${rest}`);
    if (!namesNetworkPath(joined)) return false;
    const inner = key(joined);
    return (
      inner !== outer && !inner.startsWith(outer.endsWith(style.sep) ? outer : outer + style.sep)
    );
  });
}

function namesNetworkQuery(query: string, root: string | undefined, home: string): boolean {
  const bare = query
    .trim()
    .replace(/^["']?@?["']?/, "")
    .replace(/["']$/, "");
  if (namesNetworkPath(bare, win32.normalize(bare))) return true;
  const fromHome = /^~(?:[/\\]|$)/.test(bare);
  if (fromHome) return leavesForNetwork(home, bare.slice(1));
  const absolute = posix.isAbsolute(bare) || win32.isAbsolute(bare);
  return !absolute && root !== undefined && leavesForNetwork(root, bare);
}

export async function chatFileSuggestions(
  services: CliServices,
  { workspaceId, tabId, query }: RpcParams<"chat.fileSuggestions">,
  system: Pick<FolderSystem, "home"> = SYSTEM_FOLDERS,
): Promise<RpcResult<"chat.fileSuggestions">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  const root = workspaceOf(services, workspaceId)?.rootPath;
  if (namesNetworkQuery(query, root, system.home())) return { paths: [] };
  const { paths } = await services
    .ui("chat.fileSuggestions", { workspaceId, tabId, query })
    .catch(unavailable);
  return { paths: paths.slice(0, MAX_FILE_SUGGESTIONS) };
}

export async function runChatCommand(
  services: CliServices,
  { workspaceId, tabId, name, args: given, from }: RpcParams<"chat.command">,
  system: FolderSystem = SYSTEM_FOLDERS,
  relay?: RelaySender,
): Promise<RpcResult<"chat.command">> {
  const tab = await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  const bare = name.replace(/^\//, "");
  const lower = bare.toLowerCase();
  if (from && tab.type === "claude" && remoteControlCommand(`/${bare}`)) {
    const target = { workspaceId, tabId };
    return {
      remoteControl: await applyRemoteControl(services, target).catch(chatExecutionFailure),
    };
  }
  const { commands } = await services
    .ui("chat.commands", { workspaceId, tabId })
    .catch(unavailable);
  const command =
    commands.find((c) => c.name.toLowerCase() === lower) ??
    commands.find((c) => c.aliases?.some((alias) => alias.toLowerCase() === lower));
  if (relay && command?.runs === "send") {
    await sendChat(
      services,
      { workspaceId, tabId, text: `/${command.name}${given ? ` ${given}` : ""}` },
      undefined,
      relay,
    );
    return {};
  }
  if (command?.runs !== "command") {
    throw new RpcFailure(
      RpcErrorCode.InvalidParams,
      !command
        ? `/${bare} is not a command this chat lists (chat.commands)`
        : command.runs === "send"
          ? `/${bare} is the agent's own: send it as a message (chat.send)`
          : `/${bare} sets what chat.configure sets`,
    );
  }
  const args =
    command.name === "add-dir" && given?.trim()
      ? await folderToAdd(await addDirPath(services, workspaceId, tabId, given, system), system)
      : given;
  return services
    .ui(
      "chat.command",
      {
        workspaceId,
        tabId,
        name: command.name,
        ...(args ? { args } : {}),
        ...(relay ? { from: relay } : {}),
      },
      SETTINGS_TIMEOUT_MS,
    )
    .catch(chatExecutionFailure);
}

async function addDirPath(
  services: CliServices,
  workspaceId: string,
  tabId: string,
  given: string,
  system: FolderSystem,
): Promise<string> {
  const p = system.platform === "win32" ? win32 : posix;
  const path = given.trim().replace(/^(["'])(.*)\1$/, "$2");
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) {
    return p.join(system.home(), path.slice(1));
  }
  if (p.isAbsolute(path)) return path;
  const info = await services
    .ui("chat.state", { workspaceId, tabId, peek: true })
    .catch(() => null);
  const cwd = info?.cwd ?? workspaceOf(services, workspaceId)?.rootPath ?? system.home();
  return p.resolve(cwd, path);
}

export async function changeChatProfile(
  services: CliServices,
  { workspaceId, tabId, profile, fresh, stop }: RpcParams<"chat.profile">,
): Promise<RpcResult<"chat.profile">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  return services
    .ui(
      "chat.profile",
      { workspaceId, tabId, profile, fresh: fresh ?? false, ...(stop ? { stop } : {}) },
      SETTINGS_TIMEOUT_MS,
    )
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (/ has no profile /.test(message))
        throw new RpcFailure(RpcErrorCode.InvalidParams, message);
      return unavailable(error);
    });
}

export async function interruptChat(
  services: CliServices,
  { workspaceId, tabId }: RpcParams<"chat.interrupt">,
): Promise<RpcResult<"chat.interrupt">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  await services.ui("chat.interrupt", { workspaceId, tabId }).catch(unavailable);
  return {};
}

export async function restartChat(
  services: CliServices,
  { workspaceId, tabId }: RpcParams<"chat.restart">,
): Promise<RpcResult<"chat.restart">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  await services.ui("chat.restart", { workspaceId, tabId }).catch(chatFailure);
  return {};
}

export async function checkChatSignIn(
  services: CliServices,
  { workspaceId, tabId }: RpcParams<"chat.checkSignIn">,
): Promise<RpcResult<"chat.checkSignIn">> {
  await tabOf(services, workspaceId, tabId, ["codex"]);
  return services.ui("chat.checkSignIn", { workspaceId, tabId }).catch(chatFailure);
}
