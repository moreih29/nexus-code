import { ipcCallResult, unwrapIpcResult } from "@/ipc/client";
import { headlessBrowserTab } from "@/state/operations/tabs";
import { useBrowserPermissionsStore } from "@/state/stores/browser-permissions";
import { useBrowserRuntimeStore } from "@/state/stores/browser-runtime";
import { useTabsStore } from "@/state/stores/tabs";
import { BROWSER_PARTITION } from "../../../shared/browser/partition";
import { PERMISSION_TOGGLES } from "../../../shared/security/browser-permissions";
import { startBrowserRecording, stopBrowserRecording } from "../browser/recorder";
import { callOrFail, navigableUrl, tabRecord } from "./action-helpers";
import { type CliUiHandler, UiRequestError } from "./handler";
import { openTab } from "./placement";

type BrowserOp =
  | "browser.permissions"
  | "browser.permissions.revoke"
  | "browser.devtools"
  | "browser.open"
  | "browser.showHeadless"
  | "browser.record.start"
  | "browser.record.stop"
  | "browser.navigate";

export const browserActionHandlers: { [K in BrowserOp]: CliUiHandler<K> } = {
  "browser.permissions": async ({ workspaceId }) => ({
    global: useBrowserPermissionsStore.getState().grants,
    sites: unwrapIpcResult(
      await ipcCallResult("browserPermission", "listRemembered", { workspaceId }),
    )
      .filter((entry) => entry.profile === "")
      .map(({ origin, permission, decision }) => ({ origin, permission, decision })),
  }),
  "browser.permissions.revoke": async (target) => {
    if (target.scope === "global") {
      const toggle = PERMISSION_TOGGLES.find(
        ({ key, permissions }) =>
          key === target.permission || permissions.some((p) => p === target.permission),
      );
      if (!toggle)
        throw new UiRequestError(
          `no browser permission "${target.permission}"; the global ones are ${PERMISSION_TOGGLES.map(({ key }) => key).join(", ")}`,
        );
      const store = useBrowserPermissionsStore.getState();
      const revoked = toggle.permissions.filter((p) => store.grants[p] === true);
      if (revoked.length > 0) store.setGrant(toggle.permissions, false);
      return { revoked };
    }
    const { workspaceId, origin, permission } = target;
    const remembered = unwrapIpcResult(
      await ipcCallResult("browserPermission", "listRemembered", { workspaceId }),
    ).find(
      (entry) => entry.profile === "" && entry.origin === origin && entry.permission === permission,
    );
    if (!remembered)
      throw new UiRequestError(
        `no remembered ${permission} decision for ${origin}; nexus browser permissions lists them`,
      );
    if (remembered.decision !== "allow")
      throw new UiRequestError(
        `${origin} is blocked from ${permission}; forgetting that would let it ask again, so it is the user's, in Settings`,
      );
    unwrapIpcResult(
      await ipcCallResult("browserPermission", "revoke", {
        workspaceId,
        origin,
        permission: remembered.permission,
      }),
    );
    return { revoked: [permission] };
  },
  "browser.devtools": async ({ workspaceId, tabId }) => {
    if (tabRecord(workspaceId, tabId).type !== "browser")
      throw new UiRequestError("choose a browser tab");
    await callOrFail(ipcCallResult("browser", "openDevTools", { tabId }));
    return {};
  },

  "browser.open": async ({ workspaceId, url, placement }) => {
    const target = navigableUrl(url);
    const tabId = openTab(
      workspaceId,
      {
        type: "browser",
        props: {
          initialUrl: target,
          lastUrl: target,
          partition: BROWSER_PARTITION,
        },
      },
      placement,
    );
    return { tabId, url: target };
  },

  "browser.showHeadless": async ({ workspaceId, tabId, url, placement }) => {
    if (useTabsStore.getState().byWorkspace[workspaceId]?.[tabId]) return {};
    openTab(workspaceId, headlessBrowserTab(workspaceId, tabId, url), placement);
    return {};
  },

  "browser.record.start": async ({ recordingId, audio, maxSeconds }) => {
    try {
      await startBrowserRecording(recordingId, audio, maxSeconds);
    } catch (error) {
      throw new UiRequestError(
        `the page could not be captured: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return {};
  },

  "browser.record.stop": async ({ recordingId }) => {
    await stopBrowserRecording(recordingId);
    return {};
  },

  "browser.navigate": async ({ workspaceId, tabId, action, url }) => {
    const tab = tabRecord(workspaceId, tabId);
    if (tab.type !== "browser") throw new UiRequestError("that tab is not a browser");
    const runtime = useBrowserRuntimeStore.getState().runtimes.get(tabId);
    if (action === "goto") {
      const target = navigableUrl(url ?? "");
      if (runtime) await callOrFail(ipcCallResult("browser", "navigate", { tabId, url: target }));
      else useTabsStore.getState().setBrowserLastUrl(workspaceId, tabId, target);
      return { url: target };
    }
    if (!runtime) {
      throw new UiRequestError(
        "that browser has not loaded: its workspace has not been opened since NexusCode started",
      );
    }
    if (action === "back") await callOrFail(ipcCallResult("browser", "goBack", { tabId }));
    else if (action === "forward") {
      await callOrFail(ipcCallResult("browser", "goForward", { tabId }));
    } else await callOrFail(ipcCallResult("browser", "reload", { tabId }));
    return {};
  },
};
