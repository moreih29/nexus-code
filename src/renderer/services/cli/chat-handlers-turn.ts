import i18next from "i18next";
import { isUnder } from "../../../shared/fs/relative-path";
import { toolSummary } from "../../components/chat/tool-row";
import { useTabsStore } from "../../state/stores/tabs";
import { agentTabController } from "../chat/agent-tab";
import { conversationMarkdown } from "../chat/app-commands";
import { attachRootOf, attachSlotOf } from "../chat/attach-folders";
import { existingChatController } from "../chat/claude/controller";
import { existingCodexController } from "../chat/codex/controller";
import { isWaiting } from "../chat/model";
import { chatKey, useChatStore } from "../chat/store";
import { refreshClaudeSessions } from "../chat/terminal-twin";
import { type ChatSource, conversationOf, viewToolOf } from "../remote/chat-page";
import { chatPanelOf } from "../remote/chat-panel";
import { tabSource } from "../remote/chat-watch";
import { runSourceOf } from "../remote/run-page";
import {
  applySettings,
  hasSettings,
  modelPickerContextOf,
  placeOf,
  whenReady,
} from "./chat-action-settings";
import {
  askMcp,
  claudeTab,
  extrasOf,
  infoOf,
  itemByKey,
  openedTab,
  readableTab,
  readSourceOf,
  sourceOf,
  workspaceRoot,
} from "./chat-action-tabs";
import type { ChatHandlers } from "./chat-handler-types";
import { chatChoicesOf } from "./chat-settings";
import { chatItemIndexOf, pageEntriesOf } from "./chat-view";
import { linkCandidates, outsideFilesOf, sourcePresent, watchChatSources } from "./file-links";
import { UiRequestError } from "./handler";

export const turnHandlers = {
  "chat.unqueue": async ({ workspaceId, tabId, id }) => {
    const { controller } = await openedTab(workspaceId, tabId);
    const item = controller.removeQueued(id);
    if (!item) throw new UiRequestError(`no held message ${id}: it went`);
    return { text: item.text };
  },

  "chat.editHeld": async ({ workspaceId, tabId, id, text, device, from }) => {
    const { controller } = await openedTab(workspaceId, tabId);
    const item = controller.state.queue.find((q) => q.id === id);
    if (!item) throw new UiRequestError(`no held message ${id}: it went`);
    if (!text.trim() && item.images.length === 0) {
      throw new UiRequestError("a message needs text or an image");
    }
    if (!controller.editQueued(id, text, device, from))
      throw new UiRequestError(`no held message ${id}: it went`);
    return {};
  },

  "chat.dropHeld": async ({ agentsOnly }) => {
    let dropped = 0;
    for (const [workspaceId, tabs] of Object.entries(useTabsStore.getState().byWorkspace)) {
      for (const tab of Object.values(tabs ?? {})) {
        if (tab.type !== "claude" && tab.type !== "codex") continue;
        const queue = useChatStore.getState().tabs[chatKey(workspaceId, tab.id)]?.queue ?? [];
        const theirs = queue.filter((q) => q.from?.device || (!agentsOnly && q.device));
        if (theirs.length === 0) continue;
        const target = agentTabController(workspaceId, tab.id);
        for (const q of theirs) if (target?.controller.removeQueued(q.id)) dropped++;
      }
    }
    return { dropped };
  },

  "chat.withdraw": async ({ workspaceId, tabId, itemKey }) => {
    const controller = await claudeTab(workspaceId, tabId, true);
    const item = itemByKey(workspaceId, tabId, itemKey);
    if (item.kind !== "user") throw new UiRequestError(`no message ${itemKey} of the user's there`);
    if (!isWaiting(item) || !item.sentUuid) return { withdrawn: false };
    if (!controller.supports("cancel_async_message")) {
      throw new UiRequestError("its program cannot take a message back");
    }
    return { withdrawn: await controller.withdraw(item.sentUuid) };
  },

  "chat.hurry": async ({ workspaceId, tabId }) => {
    const controller = await claudeTab(workspaceId, tabId, true);
    const { model } = controller.state;
    if (model.running && model.items.some(isWaiting)) await controller.readHeldNow();
    return {};
  },

  "chat.export": async ({ workspaceId, tabId }) => {
    const { agent } = await openedTab(workspaceId, tabId, true);
    const target = agentTabController(workspaceId, tabId);
    if (target?.agent === "codex") await target.controller.loadWholeHistory();
    const { items, tools } = conversationOf(sourceOf(workspaceId, tabId, agent));
    const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
    const cwd = tab?.type === "claude" || tab?.type === "codex" ? tab.props.cwd : "";
    return {
      markdown: conversationMarkdown(items, tools, (tool) => toolSummary(tool, cwd), {
        user: i18next.t("chat.commands.export_user"),
        assistant: agent === "claude" ? "Claude" : "Codex",
      }),
    };
  },

  "chat.entryItem": async ({ workspaceId, tabId, i }) => {
    const { agent } = await openedTab(workspaceId, tabId, true);
    const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
    const index = chatItemIndexOf(chat, i, extrasOf(workspaceId, tabId, agent));
    const item =
      index === null ? undefined : conversationOf(sourceOf(workspaceId, tabId, agent)).items[index];
    if (!item) throw new UiRequestError(`no message #${i} in that tab`);
    return {
      itemKey: item.key,
      kind: item.kind,
      ...(item.kind === "user" ? { text: item.text } : {}),
    };
  },

  "chat.restart": async ({ workspaceId, tabId }) => {
    const target = agentTabController(workspaceId, tabId);
    if (!target) throw new UiRequestError("that tab is not a Claude or Codex tab");
    const { phase } = target.controller.state;
    if (phase === "ended" || phase === "ready") await target.controller.restart();
    else if (phase === "idle" || phase === "failed" || phase === "not-found")
      await target.controller.open();
    else if (phase === "held") throw new UiRequestError("its workspace's connection dropped");
    else throw new UiRequestError("its program is starting");
    return {};
  },

  "chat.checkSignIn": async ({ workspaceId, tabId }) => {
    const target = agentTabController(workspaceId, tabId);
    if (target?.agent !== "codex") throw new UiRequestError("that tab is not a Codex tab");
    await target.controller.refreshAccount();
    target.controller.flushNow();
    return { signedOut: target.controller.model.signedOut === true };
  },

  "chat.outsideFiles": async ({ workspaceId }) => outsideFilesOf(workspaceId),

  "chat.fileLinks": async ({ workspaceId, tabId, links }) => {
    watchChatSources();
    const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
    if (tab?.type !== "claude" && tab?.type !== "codex") {
      throw new UiRequestError("that tab is not a Claude or Codex tab");
    }
    const root = workspaceRoot(workspaceId);
    const attachRoot = await attachRootOf(workspaceId);
    const allowsAttachment = (file: string) =>
      isUnder(file, root) ||
      (attachRoot !== null && attachSlotOf(attachRoot, workspaceId, file) !== null);
    const sources = new Map<string | undefined, Promise<ChatSource | null>>();
    const sourceFor = (runId: string | undefined) => {
      const known = sources.get(runId) ?? readSourceOf(workspaceId, tabId, runId).catch(() => null);
      sources.set(runId, known);
      return known;
    };
    const candidates: (string[] | null)[] = [];
    for (const { href, source } of links) {
      const chat = await sourceFor(source.runId);
      candidates.push(chat && linkCandidates(chat, tab.props.cwd, href, source, allowsAttachment));
    }
    return { candidates };
  },

  "chat.sourcesPresent": async ({ workspaceId, tabId, sources }) => {
    const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
    if (tab?.type !== "claude" && tab?.type !== "codex")
      return { present: sources.map(() => false) };
    const read = new Map<string | undefined, Promise<ChatSource | null>>();
    const present: boolean[] = [];
    for (const source of sources) {
      const runId = source.kind === "file" ? undefined : source.runId;
      const known =
        read.get(runId) ??
        (runId === undefined
          ? Promise.resolve(tabSource(workspaceId, tabId, tab.type))
          : runSourceOf(workspaceId, tabId, runId).catch(() => null));
      read.set(runId, known);
      const chat = await known;
      present.push(chat !== null && sourcePresent(chat, source));
    }
    return { present };
  },

  "chat.interrupt": async ({ workspaceId, tabId }) => {
    const target = await openedTab(workspaceId, tabId);
    const { state } = infoOf(workspaceId, tabId, target);
    if (state !== "working" && state !== "asking")
      throw new UiRequestError("it has no turn to stop");
    await target.controller.interrupt();
    return {};
  },

  "chat.sandbox": async ({ workspaceId, tabId }) => {
    const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
    if (tab?.type === "codex") {
      return (await existingCodexController(workspaceId, tabId)?.cliSandbox()) ?? null;
    }
    if (tab?.type === "claude") {
      return (await existingChatController(workspaceId, tabId)?.cliSandbox()) ?? null;
    }
    return null;
  },

  "chat.mode": async ({ workspaceId, tabId }) => {
    const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
    if (tab?.type !== "claude" && tab?.type !== "codex") return null;
    const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
    const model = chat?.model;
    const mode =
      chat?.phase === "ready" &&
      model?.process === "running" &&
      model.permissionMode === model.confirmedPermissionMode
        ? model.confirmedPermissionMode
        : undefined;
    return { agent: tab.type, ...(mode === undefined ? {} : { mode }) };
  },

  "chat.settings": async ({
    workspaceId,
    tabId,
    settings,
    user,
    allowDangerousMode,
    expectedMode,
  }) => {
    const target = await openedTab(workspaceId, tabId);
    if (hasSettings(settings))
      await applySettings(workspaceId, tabId, target, settings, {
        allowDangerousMode: user || allowDangerousMode,
        expectedMode,
      });
    else await whenReady(workspaceId, tabId, target.agent, true);
    const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
    if (!chat) throw new UiRequestError("that tab is gone");
    return chatChoicesOf(target.agent, chat.model, modelPickerContextOf(target, chat.model));
  },

  "chat.rename": async ({ workspaceId, tabId, title }) => {
    const target = await readableTab(workspaceId, tabId);
    useTabsStore.getState().renameTab(workspaceId, tabId, title.trim());
    const chat = useChatStore.getState().tabs[chatKey(workspaceId, tabId)];
    if (target.agent === "claude" && chat?.model.process === "running") {
      void target.controller.renameSession(title).catch(() => {});
    }
    const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
    if (!tab) throw new UiRequestError("that tab is gone");
    return { title: tab.title };
  },

  "chat.toolCall": async ({ workspaceId, tabId, toolUseId, maxText, runId }) => {
    const source = await readSourceOf(workspaceId, tabId, runId);
    const tool = conversationOf(source).tools[toolUseId];
    if (!tool) throw new UiRequestError(`no tool call ${toolUseId} in that ${placeOf(runId)}`);
    return viewToolOf(tool, maxText);
  },

  "chat.pageEntries": async ({ page, subagents }) => ({
    entries: pageEntriesOf(page, subagents === true),
  }),

  "chat.panel": async ({ workspaceId, tabId }) => {
    const target = await readableTab(workspaceId, tabId);
    askMcp(workspaceId, tabId, target);
    if (target.agent === "claude") await refreshClaudeSessions(workspaceId);
    return chatPanelOf(sourceOf(workspaceId, tabId, target.agent));
  },
} satisfies Partial<ChatHandlers>;
