import i18next from "i18next";
import { profileOf, profilesOf } from "../../../shared/agent-profiles/profiles";
import { chatPropsWithProfile } from "../../state/operations/tabs";
import { useAgentProfilesStore } from "../../state/stores/agent-profiles";
import { useMovedConversationsStore } from "../../state/stores/moved-conversations";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import { agentTabController } from "../chat/agent-tab";
import type { ForkPoint } from "../chat/claude/controller";
import { firstVersionOf } from "../chat/claude/versions";
import { CodexConfigRefusal } from "../chat/codex/config";
import type { UserItem } from "../chat/model";
import { movedOriginals } from "../chat/moved-originals";
import { scopesOf } from "../chat/permission-scopes";
import { sameProfile } from "../chat/profile-moves";
import { chatKey, useChatStore } from "../chat/store";
import { closeTabWithConfirm } from "../editor/save/close-tab";
import { chatCommandsOf, runRemoteCommand } from "../remote/chat-commands";
import { ConfigRefusal, chatConfigOf, configSetOf } from "../remote/chat-config";
import { imageOf, readChatImage } from "../remote/chat-image";
import { conversationOf } from "../remote/chat-page";
import {
  claudeSessions,
  codexThreads,
  pastSessionsOf,
  peerCodexThreads,
  tabWithSession,
} from "../remote/history";
import { cliProfileName } from "../remote/profile-name";
import { placeOf, profileNamed, whenReady } from "./chat-action-settings";
import {
  chatPropsOf,
  claudeTab,
  infoOf,
  itemByKey,
  opened,
  openedTab,
  readableTab,
  readSourceOf,
  sourceOf,
  userMessageByKey,
  workspaceRoot,
} from "./chat-action-tabs";
import type { ChatHandlers } from "./chat-handler-types";
import { UiRequestError } from "./handler";
import { openTab } from "./placement";

export const sessionHandlers = {
  "chat.stopTask": async ({ workspaceId, tabId, taskId }) => {
    const target = await openedTab(workspaceId, tabId);
    if (target.agent !== "claude") throw new UiRequestError("a Codex chat has no tasks to stop");
    const task = useChatStore.getState().tabs[chatKey(workspaceId, tabId)]?.model.tasks[taskId];
    if (!task) throw new UiRequestError(`no task ${taskId} in that tab`);
    if (task.status !== "running") throw new UiRequestError(`the task ${taskId} is not running`);
    if (!target.controller.supports("stop_task")) {
      throw new UiRequestError(
        `its Claude Code cannot stop a task: ${firstVersionOf("stop_task")} or later can`,
      );
    }
    await target.controller.stopTask(taskId);
    return {};
  },

  "chat.rewindPreview": async ({ workspaceId, tabId, itemKey }) => {
    const target = await openedTab(workspaceId, tabId);
    if (target.agent === "codex") return target.controller.previewRewind(itemKey);
    return target.controller.previewRewind(userMessageByKey(workspaceId, tabId, itemKey).uuid);
  },

  "chat.rewind": async ({ workspaceId, tabId, itemKey, files }) => {
    const target = await openedTab(workspaceId, tabId);
    const controller = target.controller;
    if (controller.state.model.running) throw new UiRequestError("a turn is running");
    if (target.agent === "codex") {
      const item = itemByKey(workspaceId, tabId, itemKey, "codex");
      if (item.kind !== "user") throw new UiRequestError("Select a Codex user message");
      await target.controller.rewind(item, { files, draft: false });
      return {};
    }
    await controller.rewind(userMessageByKey(workspaceId, tabId, itemKey), {
      files,
      draft: false,
    });
    return {};
  },

  "chat.fork": async ({ workspaceId, tabId, itemKey, openedBy }) => {
    const target = await readableTab(workspaceId, tabId);
    const props = chatPropsOf(workspaceId, tabId);
    if (!props) throw new UiRequestError("that tab is gone");
    if (target.agent === "codex") {
      const item = itemKey ? itemByKey(workspaceId, tabId, itemKey, "codex") : undefined;
      if (item && item.kind !== "user" && item.kind !== "assistant") {
        throw new UiRequestError("Select a Codex user message or final answer");
      }
      const fork = target.controller.forkPoint(item);
      const newTab = openTab(
        workspaceId,
        {
          type: "codex",
          props: chatPropsWithProfile(workspaceId, "codex", {
            cwd: props.cwd,
            ...(openedBy ? { openedBy } : {}),
            fork,
            profileId: target.controller.profileId,
            chosen: target.controller.inheritedChoice(),
            ...target.controller.inheritedInstructions(),
          }),
        },
        { background: true },
      );
      try {
        const child = await openedTab(workspaceId, newTab);
        if (child.agent !== "codex") throw new UiRequestError("the forked tab is gone");
        await child.controller.prepareSend();
      } catch (error) {
        await closeTabWithConfirm(workspaceId, newTab, { askIfRunning: false }).catch(() => {});
        throw error;
      }
      return { tabId: newTab, ...(item?.kind === "user" ? { draft: item.text } : {}) };
    }
    const controller = target.controller;
    let fork: ForkPoint | null;
    let draft: UserItem | undefined;
    if (itemKey) {
      const item = itemByKey(workspaceId, tabId, itemKey);
      if (item.kind !== "user" && item.kind !== "assistant") {
        throw new UiRequestError(`no message ${itemKey} there to fork from`);
      }
      if (!item.uuid) throw new UiRequestError("that message has no id yet");
      fork = controller.forkPoint(item.uuid, { before: item.kind === "user" });
      if (item.kind === "user") draft = item;
    } else {
      const point = controller.forkPoint("", { before: false });
      fork = point ? { sessionId: point.sessionId } : null;
    }
    if (!fork && !draft) throw new UiRequestError("it has no session to fork yet");
    const newTab = openTab(
      workspaceId,
      {
        type: "claude",
        props: chatPropsWithProfile(workspaceId, "claude", {
          cwd: props.cwd,
          ...(openedBy ? { openedBy } : {}),
          ...(fork ? { fork } : {}),
          ...controller.inherited(),
        }),
      },
      { background: true },
    );
    return { tabId: newTab, ...(draft?.text ? { draft: draft.text } : {}) };
  },

  "chat.background": async ({ workspaceId, tabId, toolUseId }) => {
    const controller = await claudeTab(workspaceId, tabId, true);
    const tool = conversationOf(sourceOf(workspaceId, tabId, "claude")).tools[toolUseId];
    if (!tool) throw new UiRequestError(`no tool call ${toolUseId} in that tab`);
    if (!controller.state.model.running) throw new UiRequestError("it has no turn running");
    await controller.backgroundTool(toolUseId);
    return {};
  },

  "chat.mcp": async ({ workspaceId, tabId, server, action, redirectUri, callbackUrl }) => {
    const controller = await claudeTab(workspaceId, tabId, true);
    const { model, phase } = controller.state;
    if (phase !== "ready" || model.process !== "running") {
      throw new UiRequestError("its program is not running");
    }
    if (model.mcp && !model.mcp.some((s) => s.name === server)) {
      throw new UiRequestError(`it has no MCP server "${server}"`);
    }
    switch (action) {
      case "reconnect":
        await controller.mcpReconnect(server);
        return {};
      case "enable":
      case "disable":
        await controller.mcpToggle(server, action === "enable");
        return {};
      case "signIn":
        if (!redirectUri || !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(redirectUri)) {
          throw new UiRequestError("a sign-in needs a loopback address to come back to");
        }
        return controller.mcpSignInFor(server, redirectUri);
      case "signedIn":
        if (!callbackUrl) throw new UiRequestError("a sign-in needs the address it came back to");
        await controller.mcpSignedIn(server, callbackUrl);
        return {};
    }
  },

  "chat.config": async ({ workspaceId, tabId, set }) => {
    const target = agentTabController(workspaceId, tabId);
    if (target?.agent === "codex") {
      const codex = target.controller;
      if (!set) return { config: await codex.readDefaults(true) };
      try {
        await codex.saveDefaults(set, true);
      } catch (err) {
        if (err instanceof CodexConfigRefusal) throw new UiRequestError(err.message);
        throw err;
      }
      return {};
    }
    const controller = await claudeTab(workspaceId, tabId, true);
    const read = async () => {
      const [config, listed] = await Promise.all([
        controller.readConfig(),
        controller.savedConfigKeys() ?? controller.listConfigKeys(),
      ]);
      const init = controller.state.model.init;
      return chatConfigOf({
        ...config,
        listed,
        version: controller.cliVersion(),
        models: init?.models ?? [],
        outputStyles: init?.outputStyles,
        effort: controller.supports("update_settings"),
      });
    };
    if (!set) return { config: await read() };
    if (controller.state.model.running) {
      throw new UiRequestError("it is working: its settings change once its turn ends");
    }
    let plan: ReturnType<typeof configSetOf>;
    try {
      plan = configSetOf(set, await read());
    } catch (err) {
      if (err instanceof ConfigRefusal) throw new UiRequestError(err.message);
      throw err;
    }
    await controller.applyConfig(plan.messages, { model: plan.model, effort: plan.effort });
    return {};
  },

  "chat.remoteControl": async ({ workspaceId, tabId, enabled }) => {
    const controller = await claudeTab(workspaceId, tabId, true);
    const { model, phase } = controller.state;
    if (model.init && !model.init.remoteControl) {
      if (enabled === false) return { enabled: false };
      throw new UiRequestError("its account cannot turn on Remote Control");
    }
    if (!model.init || phase !== "ready" || model.process !== "running") {
      throw new UiRequestError("its program is not ready");
    }
    return controller.setRemoteControl(enabled);
  },

  "chat.history": async ({ workspaceId, agent, query, limit, peer, hideAgentOpened }) => {
    const { workspaces, connectionStatusByWorkspaceId } = useWorkspacesStore.getState();
    const workspace = workspaces.find((w) => w.id === workspaceId);
    if (!workspace?.rootPath) throw new UiRequestError("no such workspace");
    const cwd = workspace.rootPath;
    const config = useAgentProfilesStore.getState().config;
    const listed =
      agent === "claude"
        ? await claudeSessions(
            workspaceId,
            cwd,
            profilesOf(config, "claude").map((p) => p.id),
          )
        : peer
          ? await peerCodexThreads(
              workspace,
              config,
              connectionStatusByWorkspaceId[workspaceId],
              query,
            )
          : await codexThreads(
              workspaceId,
              cwd,
              profilesOf(config, "codex").map((p) => p.id),
            );
    const name = (profileId: string) => cliProfileName(profileOf(config, agent, profileId));
    const openIn = (sessionId: string) => tabWithSession(workspaceId, agent, sessionId);
    const moved = hideAgentOpened
      ? movedOriginals(listed, useMovedConversationsStore.getState().moves)
      : undefined;
    const shown = moved
      ? listed.filter((s) => !s.openedByAgent && !moved.has(s.sessionId))
      : listed;
    return { sessions: pastSessionsOf(shown, cwd, name, query, limit, openIn) };
  },

  "chat.resume": async ({ workspaceId, agent, sessionId, tabId, emptyOnly, openedBy }) => {
    const open = tabWithSession(workspaceId, agent, sessionId);
    if (open) return { tabId: open };
    const cwd = workspaceRoot(workspaceId);
    const config = useAgentProfilesStore.getState().config;
    const listed =
      agent === "claude"
        ? await claudeSessions(
            workspaceId,
            cwd,
            profilesOf(config, "claude").map((p) => p.id),
          )
        : await codexThreads(
            workspaceId,
            cwd,
            profilesOf(config, "codex").map((p) => p.id),
          );
    const exact = listed.find((s) => s.sessionId === sessionId);
    const matches = exact ? [exact] : listed.filter((s) => s.sessionId.startsWith(sessionId));
    if (matches.length > 1) throw new UiRequestError("give more of the conversation id");
    const session = matches[0];
    if (!session)
      throw new UiRequestError(`no conversation ${sessionId} in that workspace's folder`);
    if (sessionId !== session.sessionId) {
      const alreadyOpen = tabWithSession(workspaceId, agent, session.sessionId);
      if (alreadyOpen) return { tabId: alreadyOpen };
      sessionId = session.sessionId;
    }
    if (tabId) {
      const target = await openedTab(workspaceId, tabId);
      if (target.agent !== agent) throw new UiRequestError(`that tab is not a ${agent} tab`);
      if (target.agent === "claude") {
        await target.controller.resumeSession(sessionId, session.profileId, emptyOnly);
      } else {
        await target.controller.resumeThread(
          sessionId,
          session.title,
          session.profileId,
          emptyOnly,
        );
      }
      return { tabId };
    }
    const props = { cwd, profileId: session.profileId, ...(openedBy ? { openedBy } : {}) };
    const tab =
      agent === "claude"
        ? ({
            type: "claude",
            props: chatPropsWithProfile(workspaceId, "claude", { ...props, sessionId }),
          } as const)
        : ({
            type: "codex",
            props: chatPropsWithProfile(workspaceId, "codex", {
              ...props,
              threadId: sessionId,
            }),
          } as const);
    return { tabId: openTab(workspaceId, tab, { background: true }) };
  },

  "chat.image": async ({
    workspaceId,
    tabId,
    runId,
    ref,
    maxChars,
    maxEdge,
    versioned,
    ifVersion,
  }) => {
    const image = imageOf(await readSourceOf(workspaceId, tabId, runId), ref);
    if (!image) throw new UiRequestError(`no such image in that ${placeOf(runId)}`);
    return readChatImage(image, { maxChars, maxEdge, versioned, ifVersion });
  },

  "chat.commands": async ({ workspaceId, tabId }) => {
    const target = await openedTab(workspaceId, tabId);
    const key = chatKey(workspaceId, tabId);
    const model = useChatStore.getState().tabs[key]?.model;
    if (target.agent === "claude" && !model?.init && !model?.slashCommands) {
      await whenReady(workspaceId, tabId, target.agent).catch(() => {});
    }
    const chat = useChatStore.getState().tabs[key];
    if (!chat) throw new UiRequestError("that tab is gone");
    const collaboration =
      target.agent === "codex" && (await target.controller.availableCollaborationModes());
    return { commands: chatCommandsOf(target.agent, chat.model, collaboration) };
  },

  "chat.fileSuggestions": async ({ workspaceId, tabId, query }) => {
    const target = agentTabController(workspaceId, tabId);
    if (!target) throw new UiRequestError("that tab is not a Claude or Codex tab");
    if (!opened(workspaceId, tabId)) return { paths: [] };
    return { paths: await target.controller.fileSuggestions(query) };
  },

  "chat.command": async ({ workspaceId, tabId, name, args }) => {
    const target = await openedTab(workspaceId, tabId);
    return runRemoteCommand(workspaceId, tabId, target, name, args?.trim() ?? "");
  },

  "chat.profile": async ({ workspaceId, tabId, profile, fresh, dryRun, stop }) => {
    const target = await openedTab(workspaceId, tabId);
    const config = useAgentProfilesStore.getState().config;
    const profileId = profileNamed(target.agent, profile);
    const before = chatPropsOf(workspaceId, tabId)?.profileId;
    const from = cliProfileName(profileOf(config, target.agent, before));
    const to = cliProfileName(profileOf(config, target.agent, profileId));
    if (sameProfile(profileId, before)) {
      throw new UiRequestError(`it already runs with the profile "${to}"`);
    }
    const { state } = infoOf(workspaceId, tabId, target);
    if (!stop && (state === "working" || state === "asking")) {
      throw new UiRequestError(
        state === "working"
          ? "it is working; its turn would stop (wait for it: chat wait)"
          : "it is waiting for the user to answer a request",
      );
    }
    if (dryRun) return { from, to };
    if (fresh) await target.controller.switchProfile(profileId);
    else await target.controller.continueInProfile(profileId);
    return { from, to };
  },

  "chat.answer": async ({
    workspaceId,
    tabId,
    decision,
    message,
    expect,
    byAgent,
    updatedInput,
    stop,
    always,
    planMode,
  }) => {
    const target = await openedTab(workspaceId, tabId);
    const asked =
      useChatStore.getState().tabs[chatKey(workspaceId, tabId)]?.model.permissions ?? [];
    if (asked.length === 0) throw new UiRequestError("it no longer asks anything");
    const request = asked.find((r) => r.requestId === expect);
    if (!request) {
      throw new UiRequestError("its request changed or was answered; read it again");
    }
    if (
      byAgent &&
      (request.toolName === "AskUserQuestion" || request.toolName === "ExitPlanMode")
    ) {
      throw new UiRequestError("that request is for the user to answer in the app");
    }
    if (decision === "allow" && always && always.length > 0) {
      const scopes = scopesOf(request.suggestions, (key, options) =>
        String(i18next.t(key, options)),
      );
      const suggestions = always.map((i) => {
        const scope = scopes[i];
        if (!scope) throw new UiRequestError(`the request has no suggestion ${i} to keep`);
        return scope.suggestion;
      });
      await target.controller.answerPermission(request, { kind: "allow-always", suggestions });
      return {};
    }
    if (planMode && request.toolName !== "ExitPlanMode") {
      throw new UiRequestError("only a plan's approval sets the mode it goes on in");
    }
    await target.controller.answerPermission(
      request,
      decision === "allow"
        ? {
            kind: "allow",
            ...(updatedInput ? { updatedInput } : {}),
            ...(planMode
              ? {
                  updatedPermissions: [{ type: "setMode", mode: planMode, destination: "session" }],
                }
              : {}),
          }
        : { kind: stop ? "deny-stop" : "deny", message: message ?? "" },
    );
    return {};
  },
} satisfies Partial<ChatHandlers>;
