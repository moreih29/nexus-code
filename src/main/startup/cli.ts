import os from "node:os";
import { app } from "electron";
import { EMPTY_AGENT_PROFILES, resolveProfile } from "../../shared/agent-profiles/profiles";
import { EMPTY_INSTRUCTIONS } from "../../shared/chat/instructions";
import { findProfile } from "../features/agent-profiles";
import type { createProfileConnections } from "../features/agent-profiles/connection-save";
import { instructionsFor } from "../features/chat/instructions";
import type { setupClaudeFeature } from "../features/claude/index";
import type { setupCliFeature } from "../features/cli";
import type { PortForwards } from "../features/pty/forwards";
import type { PortWatcher } from "../features/pty/ports";
import type { PtyHostHandle } from "../features/pty/types";
import {
  getActiveAppWindow,
  getFocusedAppWindow,
  showAppWindow,
} from "../features/window/app-windows";
import type { WorkspaceManager } from "../features/workspace/manager";
import { broadcast } from "../infra/ipc-router/index";
import { isWindows } from "../infra/platform";
import type { StateService } from "../infra/storage/state-service";
import { live } from "../live";

export function cliFeatureOptions({
  agentHost,
  workspaceManager,
  claudeSetup,
  profileConnections,
  stateService,
  ports,
  forwards,
}: {
  agentHost: PtyHostHandle;
  workspaceManager: WorkspaceManager;
  claudeSetup: ReturnType<typeof setupClaudeFeature>;
  profileConnections: ReturnType<typeof createProfileConnections>;
  stateService: StateService;
  ports: PortWatcher;
  forwards: PortForwards;
}): Parameters<typeof setupCliFeature>[0] {
  return {
    agentHost,
    workspaceManager,
    claudeBroker: claudeSetup.broker,
    claudeActivity: claudeSetup.activity,
    claudeAsks: claudeSetup.asks,
    remote: () => live.remote?.cli ?? null,
    onConsentsChanged: () => live.remote?.consentsChanged(),
    stopPrintRun: claudeSetup.stopPrintRun,
    activeContext: claudeSetup.activeContext,
    appVersion: app.getVersion(),
    profileConnections,
    notificationsEnabled: () => stateService.getState().osNotificationsEnabled ?? true,
    claudeInstructions: (workspaceId, tabId, launch, hook) =>
      live.chatHost?.claudeHookInstructions(workspaceId, tabId, launch, hook) ?? "",
    terminalClaudeInstructions: (workspaceId, profileId) => {
      const workspaces = workspaceManager.list();
      const workspace = workspaces.find(({ id }) => id === workspaceId);
      if (!workspace) return "";
      const state = stateService.getState();
      const configured = profileId ? findProfile(stateService, profileId) : null;
      const parent = workspaces.find(({ id }) => id === workspace.task?.parentId);
      const profile =
        configured?.agent === "claude"
          ? configured
          : resolveProfile(
              state.agentProfiles ?? EMPTY_AGENT_PROFILES,
              "claude",
              { ...workspace, parent },
              { home: os.homedir(), windows: isWindows() },
            ).profile;
      return instructionsFor(
        state.agentInstructions ?? EMPTY_INSTRUCTIONS,
        profile,
        workspaceId,
        workspaces,
      );
    },
    setPreallowedWorkspaces: (ids) => stateService.commitState({ cliPreallowedWorkspaces: ids }),
    settings: () => {
      const state = stateService.getState();
      return {
        enabled: state.cliEnabled ?? true,
        crossWorkspace: state.cliCrossWorkspace ?? "ask",
        preallowedWorkspaces: state.cliPreallowedWorkspaces,
        agentContext: state.cliAgentContext ?? true,
      };
    },
    getWindow: getActiveAppWindow,
    isAppFocused: () => {
      const win = getFocusedAppWindow();
      return win !== null && !win.isMinimized();
    },
    focusWindow: showAppWindow,
    broadcast: broadcast,
    ports,
    forwards,
    notes: {
      linksOfConversation: async (tab) =>
        live.notesFeature?.store.linksOfConversation(
          live.notesFeature.locationOf(tab.workspaceId),
          tab,
        ) ?? [],
      reportTargets: (tab) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.store.reportTargets(
          live.notesFeature.locationOf(tab.workspaceId),
          tab,
        );
      },
      reportLine: (tab, noteId, report) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.reportLine(tab, noteId, report);
      },
      list: (workspaceId) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.store.list(live.notesFeature.locationOf(workspaceId));
      },
      read: (workspaceId, noteId) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.store.read(live.notesFeature.locationOf(workspaceId), noteId);
      },
      transcript: (workspaceId, noteId) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.store.readTranscript(
          live.notesFeature.locationOf(workspaceId),
          noteId,
        );
      },
      create: (workspaceId, title) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.create(workspaceId, title);
      },
      append: (workspaceId, noteId, blocks, under) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.append(workspaceId, noteId, blocks, under);
      },
      addAsset: (workspaceId, noteId, bytes, name) => {
        if (!live.notesFeature) throw new Error("notes are not ready");
        return live.notesFeature.addAsset(workspaceId, noteId, bytes, name);
      },
    },
  };
}
