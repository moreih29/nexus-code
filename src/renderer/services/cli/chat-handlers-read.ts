import {
  isDefaultProfileId,
  portableProfileDir,
  profilesOf,
} from "../../../shared/agent-profiles/profiles";
import {
  mergeAgentInstructions,
  persistentInstructionLayers,
} from "../../../shared/chat/instructions";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import { ipcCallResult } from "../../ipc/client";
import { chatPropsWithProfile } from "../../state/operations/tabs";
import {
  saveSessionInstructions,
  useAgentInstructionsStore,
} from "../../state/stores/agent-instructions";
import {
  defaultFolderLabel,
  resolveWorkspaceProfile,
  tildePath,
  useAgentProfilesStore,
} from "../../state/stores/agent-profiles";
import { useTabsStore } from "../../state/stores/tabs";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import { agentInstructionTarget, agentTabController } from "../chat/agent-tab";
import { typedCommandOf } from "../chat/app-commands";
import { CodexReplyError } from "../chat/codex/controller";
import { fileMention } from "../chat/composer-input";
import { FAILURE } from "../chat/failure-text";
import { planUsageKeyFor } from "../chat/plan-usage";
import { chatKey, useChatStore } from "../chat/store";
import { titleOf } from "../chat/tab-title";
import { followClaudeSessions } from "../chat/terminal-twin";
import { sendFirstMessage, sendToAgentTab, submissionAt } from "../chat/transport/submission";
import { originalOf } from "../remote/chat-original";
import { chatPageOf, pageWithSubagents, unreadSubagentsOf } from "../remote/chat-page";
import { eachTimeItCan, startChatWatch, stopChatWatch, tabSource } from "../remote/chat-watch";
import { chatWorkItemOf, chatWorkOf } from "../remote/chat-work";
import { cliProfileName } from "../remote/profile-name";
import { runPageOf } from "../remote/run-page";
import { applySettings, hasSettings, profileNamed } from "./chat-action-settings";
import {
  askMcp,
  chatPropsOf,
  extrasOf,
  infoOf,
  openedTab,
  peekChat,
  peekChatInfo,
  readableTab,
  readSourceOf,
  readSubagents,
  sourceOf,
  withProfile,
} from "./chat-action-tabs";
import type { ChatHandlers } from "./chat-handler-types";
import { runTypedCommand } from "./chat-typed-command";
import { chatEntriesOf, chatSubmissionInfo, chatToolOf } from "./chat-view";
import { UiRequestError } from "./handler";
import { openTab } from "./placement";
import { profileUsage } from "./profile-usage";

export const readHandlers = {
  "chat.usage": profileUsage,
  "chat.profiles": async ({ agent, workspaceId }) => {
    const config = useAgentProfilesStore.getState().config;
    const { workspaces } = useWorkspacesStore.getState();
    const workspace = workspaces.find((w) => w.id === workspaceId);
    if (workspaceId !== undefined && !workspace) throw new UiRequestError("that workspace is gone");
    const agents: ChatAgent[] = agent ? [agent] : ["claude", "codex"];
    return {
      profiles: agents.flatMap((a) => {
        const defaultId = workspace && resolveWorkspaceProfile(a, workspace, workspaces).profile.id;
        return profilesOf(config, a).map((profile) => ({
          id: profile.id,
          name: cliProfileName(profile),
          agent: a,
          isDefault: isDefaultProfileId(profile.id),
          ...(workspace
            ? {
                workspaceDefault: defaultId === profile.id,
                path: profile.dir
                  ? portableProfileDir(tildePath(profile.dir))
                  : defaultFolderLabel(a),
              }
            : {}),
        }));
      }),
    };
  },

  "chat.open": async ({
    workspaceId,
    agent,
    cwd,
    prompt,
    placement,
    settings,
    profile,
    instructions,
    openedBy,
    from,
    user,
    allowDangerousMode,
  }) => {
    const props = chatPropsWithProfile(workspaceId, agent, {
      cwd,
      ...(openedBy ? { openedBy } : {}),
      ...(instructions === undefined ? {} : { instructions }),
      ...(profile !== undefined ? { profileId: profileNamed(agent, profile) } : {}),
    });
    const tab =
      agent === "claude"
        ? ({ type: "claude", props } as const)
        : ({ type: "codex", props } as const);
    const tabId = openTab(workspaceId, tab, placement);
    const text = prompt.trim();
    const setting = hasSettings(settings);
    if (!setting && text === "") return { tabId };
    const target = agentTabController(workspaceId, tabId);
    if (!target) throw new UiRequestError("the new tab is gone");
    try {
      if (setting) {
        await target.controller.open();
        await applySettings(workspaceId, tabId, target, settings, {
          allowDangerousMode: user || allowDangerousMode,
          confirmMode: text !== "",
        });
      }
      const typed = !user && typedCommandOf(text) !== null;
      if (typed && !setting) await target.controller.open();
      if (typed && (await runTypedCommand(workspaceId, tabId, target, text, false, from))) {
        useTabsStore.getState().setProcessTitle(workspaceId, tabId, titleOf(text));
        return { tabId };
      }
      if (setting || typed) {
        if (text !== "") await sendToAgentTab(workspaceId, tabId, target, text, from);
      } else {
        await sendFirstMessage(workspaceId, tabId, target, text, from);
      }
    } catch (err) {
      return { tabId, error: (err as Error).message };
    }
    return { tabId };
  },

  "chat.instructions": async ({ workspaceId, tabId, text }) => {
    if (text !== undefined) await saveSessionInstructions(workspaceId, tabId, text);
    const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
    if (tab?.type !== "claude" && tab?.type !== "codex") {
      throw new UiRequestError("that tab is not a Claude or Codex tab");
    }
    const session = tab.props.instructions ?? "";
    const target = agentInstructionTarget(workspaceId, tab.type, tab.props.profileId, session);
    const { config } = useAgentInstructionsStore.getState();
    return {
      instructions: mergeAgentInstructions(config, target),
      session,
      layers: persistentInstructionLayers(config, target),
    };
  },

  "chat.state": async ({ workspaceId, tabId, peek, submissionId, after, includeWaitingId }) => {
    const tracked =
      submissionId ?? (after === undefined ? undefined : submissionAt(workspaceId, tabId, after));
    if (tracked) {
      const target = agentTabController(workspaceId, tabId);
      if (!target) throw new UiRequestError("that tab is not a Claude or Codex tab");
      const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
      return {
        ...withProfile(workspaceId, tabId, chatSubmissionInfo(target.agent, chat, tracked)),
        trackedSubmission: true,
      };
    }
    if (peek) return peekChatInfo(workspaceId, tabId, includeWaitingId);
    return infoOf(workspaceId, tabId, await openedTab(workspaceId, tabId), includeWaitingId);
  },

  "chat.read": async ({ workspaceId, tabId, messages, since, subagents }) => {
    const target = await openedTab(workspaceId, tabId, true);
    const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
    return {
      ...infoOf(workspaceId, tabId, target),
      ...chatEntriesOf(chat, {
        messages,
        since,
        subagents,
        ...extrasOf(workspaceId, tabId, target.agent),
      }),
    };
  },

  "chat.peek": ({ workspaceId, tabId, turns }) => peekChat(workspaceId, tabId, turns),

  "chat.page": async ({ workspaceId, tabId, before, limit }) => {
    const target = await readableTab(workspaceId, tabId);
    const read = () => chatPageOf(sourceOf(workspaceId, tabId, target.agent), { before, limit });
    if (target.agent !== "claude") return read();
    return pageWithSubagents(read, (ids) => readSubagents(target, ids));
  },

  "chat.runPage": async ({ workspaceId, tabId, runId, before, limit }) => {
    if (!agentTabController(workspaceId, tabId)) {
      throw new UiRequestError("that tab is not a Claude or Codex tab");
    }
    return runPageOf(workspaceId, tabId, runId, { before, limit });
  },

  "chat.watch": async ({ workspaceId, tabId, watchId, limit, appends, work }) => {
    const target = await readableTab(workspaceId, tabId);
    const askWhenItCan = eachTimeItCan(
      () => {
        const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
        return chat?.phase === "ready" && chat.model.process === "running";
      },
      () => askMcp(workspaceId, tabId, target),
    );
    askWhenItCan();
    const watched = startChatWatch(
      watchId,
      () => tabSource(workspaceId, tabId, target.agent),
      limit,
      (change) => void ipcCallResult("remote", "chatChanged", { watchId, change }),
      () => void ipcCallResult("remote", "chatWatchEnded", { watchId }),
      {
        appends: appends === true,
        work: work === true,
        onChange: askWhenItCan,
        usageKey: () => {
          const props = chatPropsOf(workspaceId, tabId);
          return props ? planUsageKeyFor(target.agent, workspaceId, props.profileId) : null;
        },
        ...(target.agent === "claude" ? { follow: () => followClaudeSessions(workspaceId) } : {}),
      },
    );
    void readSubagents(target, unreadSubagentsOf(watched));
    return watched;
  },

  "chat.work": async ({ workspaceId, tabId, ...asked }) => {
    const { agent } = await readableTab(workspaceId, tabId);
    return chatWorkOf(sourceOf(workspaceId, tabId, agent), asked);
  },

  "chat.workItem": async ({ workspaceId, tabId, ...asked }) => {
    const { agent } = await readableTab(workspaceId, tabId);
    return chatWorkItemOf(sourceOf(workspaceId, tabId, agent), asked);
  },

  "chat.unwatch": async ({ watchId }) => {
    stopChatWatch(watchId);
    return {};
  },

  "chat.original": async ({ workspaceId, tabId, path }) => {
    const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
    if (!chat) throw new UiRequestError(FAILURE.tabGone);
    const before = originalOf(chat, path);
    return before === undefined ? { found: false, before: null } : { found: true, before };
  },

  "chat.tool": async ({ workspaceId, tabId, ref, runId }) => {
    if (runId !== undefined) {
      const tool = chatToolOf((await readSourceOf(workspaceId, tabId, runId)).chat, ref);
      if (!tool) throw new UiRequestError(`no tool call "${ref}" in that run`);
      return tool;
    }
    const { agent } = await openedTab(workspaceId, tabId);
    const tool = chatToolOf(
      useChatStore.getState().tabs[chatKey(workspaceId, tabId)],
      ref,
      extrasOf(workspaceId, tabId, agent),
    );
    if (!tool) throw new UiRequestError(`no tool call "${ref}" in that tab`);
    return tool;
  },

  "chat.send": async ({
    workspaceId,
    tabId,
    text,
    from,
    user,
    images,
    files = [],
    when,
    device,
    submission,
    wait,
  }) => {
    const target = await openedTab(workspaceId, tabId);
    if (!user && infoOf(workspaceId, tabId, target).state === "asking") {
      throw new UiRequestError(
        "it is waiting for the user to answer a request; that is for the user to answer",
      );
    }
    const paths = await Promise.all(
      files.map((file) => target.controller.attach(file.name, file.data)),
    );
    const mentions = paths.map(fileMention).join(" ");
    const body = mentions === "" ? text : text.trim() ? `${text}\n\n${mentions}` : mentions;
    if (!user && !images?.length) {
      const command = await runTypedCommand(
        workspaceId,
        tabId,
        target,
        body,
        when === "after",
        from,
      );
      if (command) return { command };
    }
    const trustedSubmission = user && !from ? submission : undefined;
    try {
      return await sendToAgentTab(
        workspaceId,
        tabId,
        target,
        body,
        from,
        images,
        when,
        device,
        trustedSubmission,
        wait,
      );
    } catch (error) {
      if (trustedSubmission && error instanceof CodexReplyError) return { rejected: error.message };
      throw error;
    }
  },
} satisfies Partial<ChatHandlers>;
