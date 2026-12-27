import { join } from "node:path";
import { app, session, shell } from "electron";
import { profilePartition } from "../../shared/browser/profiles";
import {
  isLspLanguageOnForWorkspace,
  lspInitializationOptions,
  lspServerPath,
  lspSettingsFromState,
} from "../../shared/lsp/settings";
import type { SummaryLanguage } from "../../shared/notes/summary-speakers";
import { ListeningPortsResultSchema } from "../../shared/pty/ports";
import { GIT_STATUS_COALESCE_DEBOUNCE_MS } from "../../shared/util/timing-constants";
import { findProfile, registerAgentProfilesChannel } from "../features/agent-profiles";
import { openConnectionKeys } from "../features/agent-profiles/connection-keys";
import { createProfileConnections } from "../features/agent-profiles/connection-save";
import {
  getBrowserRegistry,
  initBrowserFeature,
  registerBrowserCloser,
  setBrowserAddressResolver,
} from "../features/browser";
import { installClientCertificateChoice } from "../features/browser/client-certificates";
import { registerBrowserDownloadsChannel } from "../features/browser/downloads-ipc";
import { PasswordFileSchema, PasswordVault } from "../features/browser/password-vault";
import { registerBrowserPasswordsChannel } from "../features/browser/passwords-ipc";
import { BrowserPermissionPromptManager } from "../features/browser/permission-prompt-manager";
import {
  flushBrowserPlaces,
  forgetBrowserPlaces,
  openWithBetterSqlite,
  registerBrowserPlacesChannel,
} from "../features/browser/places-ipc";
import { noteRemovedProfile, removeProfileFolders } from "../features/browser/profile-folders";
import { registerBrowserProfilesChannel } from "../features/browser/profiles-ipc";
import { carryWorkspaceSignInsOver } from "../features/browser/workspace-sign-ins";
import { reportWatchFailure } from "../features/fs/bridge/watch-failure-log";
import { AgentGitWatcher } from "../features/git/bridge/agent-watch";
import { GitAutofetchScheduler } from "../features/git/domain/autofetch";
import {
  GitHelpersIpcManager,
  registerGitHelperIpcChannels,
} from "../features/git/domain/helpers/ipc";
import { GitRegistry } from "../features/git/domain/registry";
import { createStatusCoalescer } from "../features/git/domain/status-coalescer";
import { registerGitChannel } from "../features/git/ipc";
import { registerAutofetchChannel } from "../features/git/ipc/autofetch-handlers";
import { createKeychain, registerKeychainChannel } from "../features/keychain";
import { SEALED_FILES } from "../features/keychain/files";
import { startConfiguredLspHost } from "../features/lsp/host";
import { registerLspChannel } from "../features/lsp/ipc";
import { registerNotesChannel } from "../features/notes/index";
import { localClaudeSummary } from "../features/notes/summary-claude";
import { PortForwards } from "../features/pty/forwards";
import { PortWatcher } from "../features/pty/ports";
import type { PtyHostHandle } from "../features/pty/types";
import { SealedFile } from "../features/remote/sealed-file";
import { deniedMedia } from "../features/shell/privacy";
import { registerTaskChannel } from "../features/tasks/ipc";
import { getActiveAppWindow } from "../features/window/app-windows";
import { broadcast } from "../infra/ipc-router/index";
import { live } from "../live";
import type { MainContext } from "./context";

export async function startGit(ctx: MainContext): Promise<void> {
  const { userData, workspaceManager, workspaceStorage, gitWatcherFailures } = ctx;
  live.gitStatusCoalescer = createStatusCoalescer({ delayMs: GIT_STATUS_COALESCE_DEBOUNCE_MS });
  live.gitHelpersIpc = new GitHelpersIpcManager({
    userDataDir: userData,
    broadcast: broadcast,
  });
  await live.gitHelpersIpc.start();
  registerGitHelperIpcChannels(live.gitHelpersIpc);
  live.gitWatcher = new AgentGitWatcher(workspaceManager, (workspaceId) => {
    live.gitStatusCoalescer?.schedule(workspaceId, async () => {
      await live.gitRegistry?.refreshStatus(workspaceId);
    });
  });
  live.gitRegistry = new GitRegistry(workspaceManager, broadcast, null, {
    coalescer: live.gitStatusCoalescer ?? undefined,
    askpassManager: live.gitHelpersIpc,
    onRepoInfoChanged(workspaceId, info) {
      if (info.kind === "repo") {
        void live.gitWatcher?.watch(workspaceId, info.gitDir).catch((error) => {
          reportWatchFailure(gitWatcherFailures, "git agent watcher", workspaceId, error);
        });
      } else {
        live.gitWatcher?.disposeWorkspace(workspaceId);
        live.gitStatusCoalescer?.cancel(workspaceId);
      }
    },
  });
  live.gitAutofetch = new GitAutofetchScheduler({
    registry: live.gitRegistry,
    storage: workspaceStorage,
    workspaceManager,
    broadcast: broadcast,
  });
  live.gitAutofetch.start();
  registerAutofetchChannel(live.gitAutofetch);
  registerGitChannel(live.gitRegistry, workspaceStorage, live.gitAutofetch, workspaceManager);
  const registry = live.gitRegistry;
  registerTaskChannel({
    manager: workspaceManager,
    getRepository: async (workspaceId) => {
      const repo = await registry.getOrDetect(workspaceId);
      if (repo) return repo;
      await registry.refreshDetection(workspaceId);
      return registry.getOrDetect(workspaceId);
    },
  });
}

export function startPorts(ctx: MainContext, agentHost: PtyHostHandle) {
  const { stateService, workspaceManager } = ctx;
  live.portWatcher = new PortWatcher(
    agentHost,
    async (workspaceId) => {
      const channel = await workspaceManager.peekAgentChannel(workspaceId);
      if (!channel) {
        throw new Error(`${workspaceManager.getName(workspaceId) ?? workspaceId} is not connected`);
      }
      const result = await channel.call("pty.listeningPorts", { workspaceId });
      return ListeningPortsResultSchema.parse(result).ports;
    },
    (entry) => broadcast("pty", "ports", entry),
  );

  const forwards = new PortForwards({
    ssh: (workspaceId) => workspaceManager.getSshForwarding(workspaceId),
    broadcast: (entry) => broadcast("pty", "forwards", entry),
    saved: stateService.getState().portForwardsByWorkspace,
    save: (workspaceId, list) => {
      const { [workspaceId]: _old, ...rest } =
        stateService.getState().portForwardsByWorkspace ?? {};
      stateService.setState({
        portForwardsByWorkspace: list.length > 0 ? { ...rest, [workspaceId]: list } : rest,
      });
    },
  });
  live.portForwards = forwards;
  setBrowserAddressResolver({
    rewrites: (workspaceId, url) => forwards.rewrites(workspaceId, url),
    resolve: (workspaceId, url) => forwards.localUrl(workspaceId, url),
  });
  live.portForwards = forwards;
  setBrowserAddressResolver({
    rewrites: (workspaceId, url) => forwards.rewrites(workspaceId, url),
    resolve: (workspaceId, url) => forwards.localUrl(workspaceId, url),
  });
  return { ports: live.portWatcher, forwards };
}

export async function startKeychain(
  ctx: MainContext,
  agentProfilesChanged: (connectionChangedProfileId?: string) => void,
  pruneDeletedProfileKeys: () => void,
) {
  const { userData, stateService, logger } = ctx;
  live.keychain = await createKeychain({
    userData,
    state: stateService,
    warn: (message) => logger.warn(`keychain: ${message}`),
    info: (message) => logger.info(`keychain: ${message}`),
  });
  live.keychainChannel = registerKeychainChannel(live.keychain);

  live.profileConnectionKeys = await openConnectionKeys(live.keychain);
  const profileConnections = createProfileConnections(
    stateService,
    live.profileConnectionKeys,
    agentProfilesChanged,
  );
  live.agentProfiles = registerAgentProfilesChannel(
    stateService,
    live.profileConnectionKeys,
    profileConnections,
  );
  pruneDeletedProfileKeys();
  return { keychain: live.keychain, profileConnections };
}

export function startLsp(ctx: MainContext): void {
  const { stateService, workspaceManager } = ctx;
  const lspSettings = () => lspSettingsFromState(stateService.getState());
  live.lspHost = startConfiguredLspHost({
    workspaceManager,
    agentHostOptions: {
      isLanguageEnabled: (workspaceId, languageId) =>
        isLspLanguageOnForWorkspace(lspSettings(), workspaceId, languageId),
      maxActiveWorkspaces: () => lspSettings().maxActiveWorkspaces,
      initializationOptions: (languageId, preset) =>
        lspInitializationOptions(lspSettings(), languageId, preset.initializationOptions),
      serverPath: (languageId) => lspServerPath(lspSettings(), languageId),
    },
  });
  registerLspChannel(live.lspHost, stateService);
}

export function startBrowser(ctx: MainContext): void {
  const { stateService, workspaceManager, workspaceStorage, globalStorage } = ctx;
  const browserPermissionManager = new BrowserPermissionPromptManager({
    broadcast: broadcast,
    setRemembered: (ws, origin, permission, decision, profile) => {
      if (workspaceStorage.isOpen(ws)) {
        workspaceStorage.setOriginPermission(ws, origin, permission, decision, profile);
      }
    },
  });

  initBrowserFeature({
    permissionDeps: {
      mediaAllowed: (mediaTypes) => {
        for (const kind of deniedMedia(mediaTypes)) {
          broadcast("browserPermission", "systemDenied", { kind });
        }
      },
      getGlobalGrant: (permission) =>
        stateService.getState().browserPermissionGrants?.[permission] === true,
      getRemembered: (ws, origin, permission, profile) => {
        if (!workspaceStorage.isOpen(ws)) return null;
        return workspaceStorage.getOriginPermission(ws, origin, permission, profile);
      },
      promptManager: browserPermissionManager,
    },
    promptManager: browserPermissionManager,
    workspaceStorage,
    globalStorage,
    profiles: () => (stateService.getState().browserProfiles ?? []).map((profile) => profile.id),
  });
  installClientCertificateChoice(
    (contents) => getBrowserRegistry()?.certificateAsk(contents) ?? "default",
    () => getActiveAppWindow(),
  );
  const downloads = registerBrowserDownloadsChannel(shell);
  registerBrowserPlacesChannel({
    userData: app.getPath("userData"),
    chromeSync: () => stateService.getState().browserChromeSync ?? {},
    signIns: (partition) => session.fromPartition(partition).cookies,
  });
  const keychain = live.keychain;
  removeProfileFolders(
    app.getPath("userData"),
    (stateService.getState().browserProfiles ?? []).map((profile) => profile.id),
  );
  const box = keychain?.box?.available ? keychain.box : null;
  const userData = app.getPath("userData");
  const passwords = new PasswordVault(
    box ? new SealedFile(join(userData, SEALED_FILES.passwords), box, PasswordFileSchema) : null,
    { isOpen: () => keychain?.isOpen() ?? false, unlock: async () => keychain?.unlock() ?? false },
  );
  registerBrowserPasswordsChannel({
    vault: passwords,
    unlocked: () => keychain?.isOpen() ?? false,
    unlock: async () => keychain?.unlock() ?? false,
    page: (tabId) => {
      const registry = getBrowserRegistry();
      const entry = registry?.get(tabId);
      if (!entry || registry?.isHeadless(tabId)) return null;
      const contents = entry.view.webContents;
      return {
        partition: entry.partition,
        url: contents.getURL(),
        run: (script) => contents.executeJavaScript(script, true),
      };
    },
    userData,
    open: openWithBetterSqlite,
  });
  keychain?.subscribe(() => broadcast("browserPasswords", "changed", {}));
  void keychain?.whenOpen("browserPasswords", async () => {
    const known = (stateService.getState().browserProfiles ?? []).map((profile) => profile.id);
    await passwords.keepProfiles(known);
  });
  registerBrowserProfilesChannel(
    (partition) => session.fromPartition(partition),
    (profile) => {
      noteRemovedProfile(userData, profile);
      forgetBrowserPlaces(profile);
      if (passwords.available && live.keychain?.isOpen()) {
        void passwords.removeProfile(profile).catch(() => {});
      }
      downloads.clear(profilePartition(profile));
      for (const workspace of globalStorage.listWorkspaces()) {
        if (!workspaceStorage.isOpen(workspace.id)) continue;
        workspaceStorage.deleteProfilePermissions(workspace.id, profile);
        browserPermissionManager.rememberedChanged(workspace.id);
      }
    },
  );
  app.on("will-quit", flushBrowserPlaces);
  registerBrowserCloser(workspaceManager);
  carryWorkspaceSignInsOver();
}

export function startNotes(ctx: MainContext, lang: SummaryLanguage): void {
  const { stateService, workspaceManager } = ctx;
  live.notesFeature = registerNotesChannel({
    userData: app.getPath("userData"),
    workspaces: () => workspaceManager.list(),
    notificationsEnabled: () => stateService.getState().osNotificationsEnabled ?? true,
    summary: {
      settings: () => stateService.getState().noteSummary,
      language: () => stateService.getState().language ?? lang,
      profile: (id) => findProfile(stateService, id),
      runClaude: localClaudeSummary({
        userData: app.getPath("userData"),
        connectionKey: async (id, target) => live.profileConnectionKeys?.get(id, target),
      }),
    },
  });
}
