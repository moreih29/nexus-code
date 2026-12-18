import os from "node:os";
import path from "node:path";
import { app, type BrowserWindow, dialog, ipcMain, powerMonitor, session } from "electron";
import { EMPTY_AGENT_PROFILES } from "../shared/agent-profiles/profiles";
import { logLinkTextStops } from "../shared/chat/link-text-scan";
import { limitLog } from "../shared/log/limit";
import { createLogger, initMainLogger } from "../shared/log/main";
import { asTaskAgent, chatAgentOf, DEFAULT_TASK_AGENT } from "../shared/sessions/task-agent";
import type { WorkspaceConnectionEventStatus } from "../shared/types/workspace";
import { pruneProfileKeys } from "./features/agent-profiles/connection-save";
import { registerAppStateChannel } from "./features/app-state";
import { getBrowserRegistry } from "./features/browser";
import { updateBrowserKeybindings } from "./features/browser/keyboard";
import { registerChatChannel } from "./features/chat/ipc";
import { setupClaudeFeature } from "./features/claude/index";
import { setupCliFeature } from "./features/cli";
import { registerClipboardChannel } from "./features/clipboard/ipc";
import {
  installAppRequestGuard,
  registerAppSchemes,
} from "./features/custom-protocols/app-schemes";
import {
  installNexusPreviewProtocol,
  PreviewDocuments,
  registerPreviewChannel,
} from "./features/custom-protocols/nexus-preview";
import { installNexusWorkspaceProtocol } from "./features/custom-protocols/nexus-workspace";
import { PreviewScopes } from "./features/custom-protocols/preview-scopes";
import { registerDialogChannel } from "./features/dialog";
import { registerEntryPointsChannels } from "./features/entry-points/ipc";
import { AgentFsWatcher } from "./features/fs/bridge/agent-watch";
import { registerFsChannel } from "./features/fs/ipc";
import { editorTabFiles, restorePickedNetworkFiles } from "./features/fs/outside-grants";
import {
  registerPickedAttachmentHandler,
  registerPickedFileHandler,
} from "./features/fs/picked-attachment";
import { installAppMenu } from "./features/menu";
import { registerRememberedVoices } from "./features/notes/remembered-voices";
import { registerPanelChannel } from "./features/panel";
import { startAgentPtyHost } from "./features/pty/agent-host";
import { registerPtyChannel } from "./features/pty/ipc";
import { installWindowsAgentFiles } from "./features/pty/windows-shell-shim";
import { registerRemoteChannel } from "./features/remote";
import { registerSystemChannel } from "./features/shell/ipc";
import { registerSshAuthPromptIpcChannels, SshAuthPromptHub } from "./features/ssh/auth-prompt";
import { SshBrowseSessionRegistry } from "./features/ssh/browse-session-registry";
import { registerSshBrowseHandlers, registerSshChannel } from "./features/ssh/ipc";
import { type SystemStatsSources, systemStatsHandler } from "./features/system-stats";
import { LocalStats } from "./features/system-stats/local";
import { installUpdatesDomain } from "./features/updates";
import {
  canUpdateInPlace,
  createElectronUpdateBackend,
} from "./features/updates/electron-update-backend";
import { appPage, closePersistence, createMainWindow } from "./features/window";
import { installAppSessionPermissions } from "./features/window/app-session-permissions";
import { getAppWindows, hasAppWindow, showAppWindow } from "./features/window/app-windows";
import { registerWindowChannel } from "./features/window/ipc";
import { logChildProcessDeaths } from "./features/window/page-health";
import { wireAppWindow } from "./features/window/wire-app-window";
import { registerWorkspaceChannel } from "./features/workspace/ipc";
import { WorkspaceManager } from "./features/workspace/manager";
import { registerWslChannel } from "./features/wsl/ipc";
import { getMainT, initMainI18n } from "./i18n";
import { NEXUS_AGENT_MODE_ENV } from "./infra/agent/local-agent-resolver";
import { createSshChannel } from "./infra/agent/ssh/channel";
import { createCachingAuthPromptHandler } from "./infra/agent/ssh/credential-cache";
import { sweepStaleControlDirs } from "./infra/agent/ssh/master";
import { ensureRemoteAgent } from "./infra/agent/ssh/ssh-bootstrap/index";
import { noteCrashDumps, startCrashDumps } from "./infra/crash-dumps";
import { installErrorSafetyNet } from "./infra/error-safety-net";
import { startEventLoopMonitor } from "./infra/event-loop-monitor";
import { broadcast, setupRouter } from "./infra/ipc-router/index";
import { isMac, isWindows, loginShell } from "./infra/platform";
import { startDesktopNotifications } from "./infra/platform/desktop-notifications";
import { keepLogsApart } from "./infra/platform/logs-dir";
import { syncUserShellPath } from "./infra/platform/shell-path";
import { hasUserData, userDataUnavailableText } from "./infra/platform/user-data-check";
import { beginRun, startLine } from "./infra/run-log";
import { GlobalStorage } from "./infra/storage/global-storage";
import { StateService } from "./infra/storage/state-service";
import { WorkspaceStorage } from "./infra/storage/workspace-storage";

import { live } from "./live";
import { appStateHooks } from "./startup/app-state";
import { chatChannelOptions } from "./startup/chat";
import { cliFeatureOptions } from "./startup/cli";
import type { MainContext } from "./startup/context";
import { installQuitHandlers } from "./startup/quit";
import { remoteChannelOptions } from "./startup/remote";
import {
  startBrowser,
  startGit,
  startKeychain,
  startLsp,
  startNotes,
  startPorts,
} from "./startup/services";
import { forgetWorkspaceState } from "./startup/workspace-removal";

if (!hasUserData(app)) {
  const { title, message } = userDataUnavailableText(
    Intl.DateTimeFormat().resolvedOptions().locale,
  );
  dialog.showErrorBox(title, message);
  process.exit(1);
}

const logsDirWarning = keepLogsApart(app);
initMainLogger();

const logger = createLogger("main");
if (logsDirWarning) logger.warn(logsDirWarning);
const gitWatcherFailures = limitLog(logger);
const linkTextStops = limitLog(createLogger("link-text"));
logLinkTextStops((line) => linkTextStops.log("warn", "stop", line));

if (!app.requestSingleInstanceLock()) {
  logger.info("NexusCode already runs on this profile: showing it instead");
  app.exit(0);
}
app.on("second-instance", () => {
  if (live.quitStarted) return;
  if (hasAppWindow()) showAppWindow();
  else live.reopenAppWindow?.();
});

startCrashDumps();
installErrorSafetyNet();
logChildProcessDeaths(app);

setupRouter();
registerPickedAttachmentHandler(ipcMain);
registerPickedFileHandler(ipcMain);

registerAppSchemes();

const previewDocuments = new PreviewDocuments();

if (!app.isPackaged) {
  process.env[NEXUS_AGENT_MODE_ENV] ??= "source";
}

if (!isWindows()) {
  process.env.SHELL = loginShell();
}

if (app.isPackaged) {
  syncUserShellPath();
}

const userData = app.getPath("userData");

const globalStorage = GlobalStorage.openFile(path.join(userData, "state.db"));
const workspaceStorage = new WorkspaceStorage(path.join(userData, "workspaces"));
const stateService = new StateService(
  path.join(userData, "state.json"),
  path.join(__dirname, "state-writer.js"),
);
restorePickedNetworkFiles(
  stateService.getState().pickedNetworkFiles ?? [],
  editorTabFiles(stateService.getState().layoutByWorkspace),
  (pickedNetworkFiles) => stateService.setState({ pickedNetworkFiles }),
);

function openAppWindow(): BrowserWindow {
  const win = createMainWindow(stateService.getState());
  wireAppWindow(win, {
    closeRunReadersOf: (opener) => live.chatHost?.closePrintRunReadersOf(opener),
    pauseAutofetch: (paused) => live.gitAutofetch?.setGlobalPaused(paused),
    closeBrowserTabsOf: (owner) => {
      const registry = getBrowserRegistry();
      registry?.disposeWindow(owner);
      if (!hasAppWindow()) registry?.disposeAll();
    },
  });
  return win;
}

function forwardBroadcast(channelName: string, event: string, args: unknown): void {
  broadcast(channelName, event, args);
}

const sshAuthPromptHub = new SshAuthPromptHub(forwardBroadcast);
const cachedSshAuthPromptHandler = createCachingAuthPromptHandler((prompt, signal) =>
  sshAuthPromptHub.request(prompt, signal),
);

function wrappedBroadcast(channelName: string, event: string, args: unknown): void {
  if (channelName === "workspace" && event === "connectionChanged") {
    const { workspaceId, status } = args as {
      workspaceId: string;
      status: WorkspaceConnectionEventStatus;
    };
    live.portForwards?.connectionChanged(workspaceId, status);
  }
  if (channelName === "workspace" && event === "removed") {
    const removedWorkspaceId = (args as { id: string }).id;
    live.portForwards?.removed(removedWorkspaceId);
    live.portWatcher?.forgetWorkspace(removedWorkspaceId);
    live.agentFsWatcher?.disposeWorkspace(removedWorkspaceId);
    live.gitWatcher?.disposeWorkspace(removedWorkspaceId);
    live.gitStatusCoalescer?.cancel(removedWorkspaceId);
    live.gitAutofetch?.disposeWorkspace(removedWorkspaceId);
    live.gitRegistry?.dispose(removedWorkspaceId);
    live.lspHost?.forgetWorkspace(removedWorkspaceId);
    live.notesFeature?.forgetWorkspace(removedWorkspaceId);
    live.remote?.forgetWorkspace(removedWorkspaceId);
    forgetWorkspaceState(stateService, removedWorkspaceId);
  }
  forwardBroadcast(channelName, event, args);
}

const workspaceManager = new WorkspaceManager(
  globalStorage,
  workspaceStorage,
  stateService,
  wrappedBroadcast,
  (options) =>
    createSshChannel(options, {
      promptHandler: cachedSshAuthPromptHandler,
    }),
  (options, deps) =>
    ensureRemoteAgent(options, {
      promptHandler: cachedSshAuthPromptHandler,
      onProgress: deps?.onProgress,
    }),
);

live.agentFsWatcher = new AgentFsWatcher(workspaceManager, forwardBroadcast);

registerEntryPointsChannels(globalStorage);
const sshBrowseRegistry = new SshBrowseSessionRegistry();
const ctx: MainContext = {
  userData,
  stateService,
  workspaceManager,
  workspaceStorage,
  globalStorage,
  logger,
  gitWatcherFailures,
  sshBrowseRegistry,
};
registerWorkspaceChannel(workspaceManager, {
  createSshChannel: (options) =>
    createSshChannel(options, {
      promptHandler: cachedSshAuthPromptHandler,
    }),
  sshBootstrap: (options) =>
    ensureRemoteAgent(options, {
      promptHandler: cachedSshAuthPromptHandler,
    }),
  browseRegistry: sshBrowseRegistry,
});
registerDialogChannel();
registerAppStateChannel(
  stateService,
  appStateHooks({ stateService, workspaceManager, logger, agentProfilesChanged }),
);

function agentProfilesChanged(connectionChangedProfileId?: string): void {
  broadcast("appState", "agentProfilesChanged", {
    config: stateService.getState().agentProfiles ?? EMPTY_AGENT_PROFILES,
    ...(connectionChangedProfileId ? { connectionChangedProfileId } : {}),
  });
  pruneDeletedProfileKeys();
}

function pruneDeletedProfileKeys(): void {
  const keys = live.profileConnectionKeys;
  if (keys) void live.keychain?.whenOpen("profileKeys", () => pruneProfileKeys(keys, stateService));
}

updateBrowserKeybindings(stateService.getState().keybindingOverrides);
registerFsChannel(workspaceManager, live.agentFsWatcher, workspaceStorage);
registerPanelChannel(workspaceStorage);
registerSshChannel();
registerSshBrowseHandlers(
  sshBrowseRegistry,
  (prompt) => sshAuthPromptHub.request(prompt),
  forwardBroadcast,
);
registerSshAuthPromptIpcChannels(sshAuthPromptHub);
registerWslChannel(sshBrowseRegistry, forwardBroadcast);
const systemStatsSources: SystemStatsSources = {
  local: new LocalStats(),
  isLocal: (workspaceId) => workspaceManager.isLocal(workspaceId),
  exists: (workspaceId) => workspaceManager.getName(workspaceId) !== null,
  remote: async (workspaceId) => {
    const channel = await workspaceManager.peekAgentChannel(workspaceId);
    return channel ? channel.call("system.stats", {}) : null;
  },
};
registerSystemChannel({
  openNewWindow: () => openAppWindow(),
  stats: systemStatsHandler(systemStatsSources),
  localWorkspaceRoots: () =>
    workspaceManager
      .list()
      .flatMap(({ location }) => (location.kind === "local" ? [location.rootPath] : [])),
});
registerWindowChannel(closePersistence);
registerClipboardChannel();
const previewScopes = new PreviewScopes(os.homedir(), undefined, (workspaceId) => {
  const location = workspaceManager.list().find(({ id }) => id === workspaceId)?.location;
  return location?.kind === "local" ? location.rootPath : undefined;
});
registerPreviewChannel(previewDocuments, previewScopes, os.homedir());

live.updatesHandle = installUpdatesDomain({
  broadcast: forwardBroadcast,
  stateService,
  currentVersion: app.getVersion(),
  updateBackend:
    app.isPackaged && canUpdateInPlace()
      ? createElectronUpdateBackend(createLogger("updates"), {
          prepareRestart: () => closePersistence.prepareUpdaterClose(getAppWindows()),
          beforeInstall() {
            stateService.flushNow();
            live.currentRun?.quit(logger, "restart to install an update");
          },
        })
      : undefined,
});

app.whenReady().then(async () => {
  live.currentRun = beginRun(path.join(userData, "running.json"), app.getVersion(), logger);
  noteCrashDumps(app.getPath("crashDumps"), live.currentRun.cutShortSince, logger);
  live.stopLoopMonitor = startEventLoopMonitor(logger, { power: powerMonitor });
  logger.info(
    startLine({
      version: app.getVersion(),
      packaged: app.isPackaged,
      platform: process.platform,
      osRelease: os.release(),
      arch: process.arch,
      locale: app.getLocale(),
      electron: process.versions.electron ?? "",
      readyMs: process.uptime() * 1000,
    }),
  );
  installAppSessionPermissions(session.defaultSession);
  installAppRequestGuard(
    session.defaultSession,
    appPage(),
    !app.isPackaged && process.env.NEXUS_CSP_REPORT_ONLY === "1",
  );
  startDesktopNotifications();

  if (isMac()) {
    app.setAboutPanelOptions({
      applicationName: app.getName(),
      applicationVersion: app.getVersion(),
      copyright: `Copyright © 2026 moreih29`,
    });
  }

  const persistedLang = stateService.getState().language;
  const lang = persistedLang ?? (app.getLocale().startsWith("ko") ? "ko" : "en");
  await initMainI18n(lang);

  installAppMenu({
    onCheckForUpdates: () => {
      live.updatesHandle?.checkManual();
    },
    t: getMainT(),
    keybindingOverrides: stateService.getState().keybindingOverrides,
  });

  if (!process.windowsStore) {
    live.updatesHandle?.startAutoChecks();
    powerMonitor.on("resume", () => live.updatesHandle?.onResume());
  }
  powerMonitor.on("resume", () => {
    live.remote?.wake();
    broadcast("system", "woke", { at: Date.now() });
  });
  powerMonitor.on("unlock-screen", () => broadcast("system", "woke", { at: Date.now() }));

  void sweepStaleControlDirs();

  await workspaceManager.init();

  installNexusWorkspaceProtocol(
    workspaceManager,
    () => live.remote?.peerFiles ?? null,
    previewScopes,
  );
  installNexusPreviewProtocol(previewDocuments);

  await startGit(ctx);

  live.agentPtyHost = startAgentPtyHost(workspaceManager, {
    knownTerminalTabs: (workspaceId) =>
      new Set(
        (stateService.getState().layoutByWorkspace?.[workspaceId]?.tabs ?? [])
          .filter((tab) => tab.type === "terminal")
          .map((tab) => tab.id),
      ),
  });
  workspaceManager.setPtySessionCloser((workspaceId) => {
    live.agentPtyHost?.closeWorkspaceSessions(workspaceId);
  });
  workspaceManager.setPtyHeldCallbacks(
    (workspaceId) => live.agentPtyHost?.restoreAfterReauth(workspaceId) ?? Promise.resolve(),
    (workspaceId) => live.agentPtyHost?.releaseHeld(workspaceId),
  );

  const notificationsEnabled = () => stateService.getState().osNotificationsEnabled ?? true;
  const claudeSetup = setupClaudeFeature({
    agentHost: live.agentPtyHost,
    workspaceManager,
    notificationsEnabled,
  });
  live.disposeClaudeFeature = claudeSetup.dispose;

  const { ports, forwards } = startPorts(ctx, live.agentPtyHost);

  const { keychain, profileConnections } = await startKeychain(
    ctx,
    agentProfilesChanged,
    pruneDeletedProfileKeys,
  );

  live.remote = await registerRemoteChannel(
    remoteChannelOptions({
      keychain: keychain,
      stateService,
      workspaceManager,
      systemStatsSources,
    }),
  ).catch((error: unknown) => {
    logger.error(`the remote did not start: ${error instanceof Error ? error.stack : error}`);
    return null;
  });

  startNotes(ctx, lang);

  live.rememberedVoices = registerRememberedVoices(app.getPath("userData"), stateService, keychain);

  live.cliFeature = setupCliFeature(
    cliFeatureOptions({
      agentHost: live.agentPtyHost,
      workspaceManager,
      claudeSetup,
      profileConnections,
      stateService,
      ports,
      forwards,
    }),
  );

  registerPtyChannel({
    agentHost: live.agentPtyHost,
    workspaceManager,
    isActiveTab: claudeSetup.isActiveTab,
    notificationsEnabled,
    onInput: (workspaceId, tabId, data) => {
      claudeSetup.noteInput(workspaceId, tabId, data);
      live.cliFeature?.noteInput(workspaceId, tabId);
    },
    onResize: (workspaceId, tabId) => live.cliFeature?.noteResize(workspaceId, tabId),
    ports,
    forwards,
    profileEnv: async (workspaceId, profileId) =>
      (await live.chatHost?.terminalProfileEnv(
        workspaceId,
        profileId,
        chatAgentOf(asTaskAgent(stateService.getState().taskAgent) ?? DEFAULT_TASK_AGENT),
      )) ?? null,
    getDefaultShell: () => stateService.getState().terminalShell,
    getCustomShells: () => stateService.getState().terminalShells,
    ...(isWindows() ? { windowsAgentFiles: installWindowsAgentFiles } : {}),
  });

  live.chatHost = registerChatChannel(
    chatChannelOptions({ workspaceManager, stateService, claudeSetup }),
  );
  workspaceManager.setChatSessionCloser(
    (workspaceId, channel) =>
      live.chatHost?.closeWorkspace(workspaceId, channel) ?? Promise.resolve(),
  );

  startLsp(ctx);

  openAppWindow();

  startBrowser(ctx);

  live.reopenAppWindow = () => {
    if (live.quitStarted || hasAppWindow()) return;
    openAppWindow();
  };
  app.on("activate", live.reopenAppWindow);
});

installQuitHandlers(ctx);
