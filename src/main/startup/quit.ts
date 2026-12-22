import { app, autoUpdater, powerMonitor } from "electron";
import { closePersistence } from "../features/window";
import { getAppWindows } from "../features/window/app-windows";
import { waitForLocalAgentShutdowns } from "../infra/agent/channel/local-channel";
import { createQuitStateFlush, finishMainShutdown } from "../infra/main-shutdown";
import { isMac } from "../infra/platform";

import { live } from "../live";
import type { MainContext } from "./context";

export function installQuitHandlers(ctx: MainContext): void {
  const { stateService, workspaceManager, logger, sshBrowseRegistry } = ctx;
  app.on("before-quit", (event) => {
    closePersistence.interceptQuit(event, getAppWindows(), () => app.quit());
  });
  autoUpdater?.on("before-quit-for-update", () => closePersistence.allowUpdaterClose());

  powerMonitor.on("shutdown", () => closePersistence.askNothing());

  app.on("window-all-closed", () => {
    sshBrowseRegistry.closeAll();
    if (!isMac()) {
      live.currentRun?.because("the last window closed");
      app.quit();
    }
  });
  const flushStateBeforeQuit = createQuitStateFlush({
    flush: () => stateService.flushNow(),
    keep: () => stateService.keepForNextLaunch(),
    quit: () => app.quit(),
    warn: (message) => logger.warn(message),
    error: (message) => logger.error(message),
  });
  app.on("will-quit", (event) => {
    if (live.quitReady) {
      if (flushStateBeforeQuit(event)) live.currentRun?.quit(logger);
      return;
    }
    event.preventDefault();
    if (live.quitStarted) return;
    live.quitStarted = true;
    void shutDownMain()
      .catch((error) => logger.error("App shutdown failed", error))
      .finally(() => {
        live.stopLoopMonitor?.();
        live.quitReady = true;
        app.quit();
      });
  });

  async function shutDownMain(): Promise<void> {
    let lspShutdown: Promise<void> | undefined;
    try {
      sshBrowseRegistry.dispose();
      live.cliFeature?.dispose();
      live.disposeClaudeFeature?.();
      live.portWatcher?.dispose();
      live.portForwards?.dispose();
      live.agentPtyHost?.dispose();
      live.chatHost?.dispose();
      live.agentProfiles?.dispose();
      live.remote?.dispose();
      live.notesFeature?.dispose();
      live.rememberedVoices?.dispose();
      live.keychainChannel?.dispose();
      lspShutdown = live.lspHost?.dispose() ?? undefined;
      live.agentFsWatcher?.dispose();
      live.gitStatusCoalescer?.clearAll();
      live.gitWatcher?.dispose();
      live.gitAutofetch?.dispose();
      live.gitRegistry?.disposeAll();
    } finally {
      await finishMainShutdown(
        {
          waitForNotes: async () => {
            await Promise.all([
              live.notesFeature?.waitForWrites(),
              live.rememberedVoices?.waitForWrites(),
            ]);
          },
          disposeGitHelpers: () => live.gitHelpersIpc?.dispose(),
          ...(lspShutdown ? { lspShutdown } : {}),
          closeWorkspaces: () => workspaceManager.close(),
          waitForLocalAgents: waitForLocalAgentShutdowns,
          warn: (message) => logger.warn(message),
        },
        closePersistence.remainingQuitMs(),
      );
    }
  }
}
