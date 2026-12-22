import { isPrivateBrowserPartition } from "../../../shared/browser/partition";
import { ipcContract } from "../../../shared/ipc/contract";
import { ipcErr, ipcOk } from "../../../shared/ipc/result";
import { COMMANDS } from "../../../shared/keybindings/commands";
import { broadcast, register, validateArgs } from "../../infra/ipc-router/index";
import type { CallContext } from "../../infra/ipc-router/router-state";
import type { GlobalStorage } from "../../infra/storage/global-storage";
import type { WorkspaceStorage } from "../../infra/storage/workspace-storage";
import { appWindowOf, getActiveAppWindow } from "../window/app-windows";
import { agentPages } from "./agent-pages";
import { noticeDownloads } from "./downloads";
import { installBrowserKeyInterceptor } from "./keyboard";
import { askBeforeLeaving } from "./leave-prompt";
import { installPageLogin, PageLogins } from "./page-logins";
import { installPageMenu } from "./page-menu";
import { findInPage, printPage, zoomDirectionOf, zoomPage, zoomPercent } from "./page-tools";
import type { BrowserPermissionPromptManager } from "./permission-prompt-manager";
import { noteBrowserIcon, noteBrowserTitle, noteBrowserVisit } from "./places-ipc";
import { clearWhenLastPageCloses } from "./private-session";
import { browserRecordings } from "./recordings";
import type { BrowserTabRegistry } from "./registry";
import type { BrowserHostWindow } from "./registry-support";

export function isLoadableFaviconUrl(url: string): boolean {
  return /^(https?:|data:image\/)/i.test(url);
}

const c = ipcContract.browser.call;
const bp = ipcContract.browserPermission.call;

export interface BrowserChannelDeps {
  readonly promptManager: BrowserPermissionPromptManager;
  readonly workspaceStorage: WorkspaceStorage;
  readonly globalStorage: GlobalStorage;
  readonly profiles?: () => readonly string[];
}

function runBrowserCommand(
  registry: BrowserTabRegistry,
  command: string,
  tabId: string,
  emit: (event: string, value: Record<string, unknown>) => void,
): void {
  const page = registry.get(tabId)?.view.webContents;
  switch (command) {
    case COMMANDS.browserReload:
      registry.reload({ tabId });
      break;
    case COMMANDS.browserHardReload:
      registry.reload({ tabId, ignoreCache: true });
      break;
    case COMMANDS.browserGoBack:
      registry.goBack({ tabId });
      break;
    case COMMANDS.browserGoForward:
      registry.goForward({ tabId });
      break;
    case COMMANDS.browserFocusUrl:
      emit("focusUrl", {});
      break;
    case COMMANDS.browserPrint:
      if (page) printPage(page);
      break;
    case COMMANDS.browserZoomIn:
    case COMMANDS.browserZoomOut:
    case COMMANDS.browserZoomReset:
      if (page) {
        emit("zoomChanged", { percent: zoomPage(page, zoomDirectionOf(command) ?? "reset") });
      }
      break;
    default: {
      const win = getActiveAppWindow();
      if (!win || win.isDestroyed()) return;
      win.webContents.focus();
      win.webContents.send("ipc:event", "command", "invoke", { id: command });
    }
  }
}

export function registerBrowserChannel(
  registry: BrowserTabRegistry,
  channelDeps?: BrowserChannelDeps,
  windowOf: (sender: { readonly id: number }) => BrowserHostWindow | null = appWindowOf,
): void {
  type Owner = { viewId: string; sender: NonNullable<CallContext["sender"]> };
  const owners = new Map<string, Owner>();

  function sendViewEvent(
    tabId: string,
    event: string,
    payload: Record<string, unknown>,
    owner = owners.get(tabId),
  ): void {
    if (!owner || owners.get(tabId) !== owner || owner.sender.isDestroyed()) return;
    owner.sender.send("ipc:event", "browser", event, { ...payload, tabId, viewId: owner.viewId });
  }

  function ownsView(tabId: string, ctx: CallContext | undefined, viewId?: string): boolean {
    const owner = owners.get(tabId);
    return (
      owner !== undefined &&
      owner.sender.id === ctx?.sender?.id &&
      (viewId === undefined || viewId === owner.viewId)
    );
  }

  registry.onLoadFailure((tabId, failure) => {
    sendViewEvent(tabId, "loadFailureChanged", { failure });
  });
  registry.onClosed((tabId) => {
    sendViewEvent(tabId, "closed", {});
    owners.delete(tabId);
  });
  registry.onRefused((tabId, url, error) => {
    const { kind, reason } = error as { kind?: unknown; reason?: unknown };
    sendViewEvent(tabId, "refused", {
      url,
      kind: typeof kind === "string" ? kind : "failed",
      message: typeof reason === "string" ? reason : error.message,
    });
  });
  const logins = new PageLogins();
  const trackPrivatePage = clearWhenLastPageCloses();
  registry.onCreate((tabId, contents) => {
    if (isPrivateBrowserPartition(registry.get(tabId)?.partition ?? "")) trackPrivatePage(contents);
  });
  registry.onOpened((openerTabId, tabId, url) => {
    sendViewEvent(openerTabId, "openTab", { url, page: tabId });
  });
  register("browser", {
    call: {
      create: (args: unknown, ctx) => {
        const { tabId, viewId, workspaceId, url, partition } = validateArgs(c.create.args, args);
        if (!ctx?.sender) return ipcErr("not-found", "Browser renderer is unavailable");
        const win = windowOf(ctx.sender);
        if (!win) return ipcErr("not-found", "Browser renderer is unavailable");
        const previous = owners.get(tabId);
        if (previous && previous.sender.id !== ctx.sender.id && !previous.sender.isDestroyed()) {
          return ipcErr("conflict", "Browser tab is open in another window");
        }
        owners.delete(tabId);
        const shown = registry.showInWindow(tabId, win);
        if (shown) agentPages()?.release(tabId);
        else if (registry.get(tabId)) registry.destroy({ tabId });
        const owner = { viewId, sender: ctx.sender };
        owners.set(tabId, owner);
        try {
          if (!shown) registry.create({ tabId, workspaceId, url, partition, win });
        } catch (error) {
          owners.delete(tabId);
          if (registry.get(tabId)) registry.destroy({ tabId });
          return ipcErr("browser-create-failed", String(error), { category: "bug" });
        }

        const entry = registry.get(tabId);
        if (!entry) {
          owners.delete(tabId);
          return ipcErr("browser-create-failed", "Browser view was not created", {
            category: "bug",
          });
        }

        const wc = entry.view.webContents;
        wc.once("destroyed", () => {
          if (owners.get(tabId) === owner) owners.delete(tabId);
        });
        const emit = (event: string, value: Record<string, unknown>) =>
          sendViewEvent(tabId, event, value, owner);
        noticeDownloads(wc.session, entry.partition, (_from, file) =>
          broadcast("browser", "downloaded", { file }),
        );

        const recorded = partition.startsWith("persist:");
        wc.on("did-navigate", (_event, navUrl, httpResponseCode, _httpStatusText) => {
          if (recorded && httpResponseCode < 400) noteBrowserVisit(partition, navUrl, "");
          emit("navigated", {
            url: navUrl,
            canGoBack: wc.navigationHistory.canGoBack(),
            canGoForward: wc.navigationHistory.canGoForward(),
          });
          emit("zoomChanged", { percent: zoomPercent(wc) });
        });
        wc.on("zoom-changed", (_event, direction) => {
          emit("zoomChanged", { percent: zoomPage(wc, direction) });
        });
        wc.on("found-in-page", (_event, result) => {
          emit("found", { matches: result.matches, active: result.activeMatchOrdinal });
        });

        wc.on("did-navigate-in-page", (_event, navUrl, isMainFrame) => {
          if (!isMainFrame) return;
          emit("navigated", {
            url: navUrl,
            canGoBack: wc.navigationHistory.canGoBack(),
            canGoForward: wc.navigationHistory.canGoForward(),
          });
        });

        wc.on("did-start-loading", () => {
          emit("loadingChanged", { isLoading: true });
        });

        wc.on("did-stop-loading", () => {
          emit("loadingChanged", { isLoading: false });
        });
        if (!entry.loadFailure && wc.isLoading()) emit("loadingChanged", { isLoading: true });

        wc.on("page-title-updated", (_event, title) => {
          if (recorded) noteBrowserTitle(partition, wc.getURL(), title);
          emit("titleUpdated", { title });
        });

        wc.on("page-favicon-updated", (_event, favicons: string[]) => {
          const loadable = favicons.filter(isLoadableFaviconUrl);
          if (recorded) noteBrowserIcon(partition, wc.getURL(), loadable[0]);
          emit("faviconUpdated", { favicons: loadable });
        });

        wc.on("focus", () => {
          emit("focused", {});
        });

        installBrowserKeyInterceptor(wc, tabId, (command, t) =>
          runBrowserCommand(registry, command, t, emit),
        );
        installPageLogin(wc, tabId, logins, () => owners.get(tabId) === owner, emit);
        askBeforeLeaving(wc, () => getActiveAppWindow());
        installPageMenu(wc, {
          openTab: (target, asPrivate) =>
            emit("openTab", { url: target, ...(asPrivate ? { private: true } : {}) }),
          private: isPrivateBrowserPartition(partition),
          back: () => registry.goBack({ tabId }),
          forward: () => registry.goForward({ tabId }),
          reload: () => registry.reload({ tabId }),
          print: () => printPage(wc),
          inspect: (x, y) => {
            if (!registry.get(tabId)?.devtoolsOpen) {
              emit("devtoolsToggled", { open: registry.openDevTools({ tabId }).open });
            }
            wc.inspectElement(x, y);
          },
          window: () => getActiveAppWindow(),
        });
        if (shown) {
          emit("navigated", {
            url: wc.getURL(),
            canGoBack: wc.navigationHistory.canGoBack(),
            canGoForward: wc.navigationHistory.canGoForward(),
          });
          emit("titleUpdated", { title: wc.getTitle() });
        }

        return ipcOk(undefined);
      },

      destroy: (args: unknown, ctx) => {
        const { tabId, viewId } = validateArgs(c.destroy.args, args);
        if (!ownsView(tabId, ctx, viewId)) return ipcOk(undefined);
        owners.delete(tabId);
        registry.destroy({ tabId });
        return ipcOk(undefined);
      },

      setBounds: (args: unknown, ctx) => {
        const { tabId, viewId, x, y, width, height } = validateArgs(c.setBounds.args, args);
        if (!ownsView(tabId, ctx, viewId)) return ipcOk(undefined);
        registry.setBounds({ tabId, x, y, width, height });
        return ipcOk(undefined);
      },

      setActive: (args: unknown, ctx) => {
        const { tabId, viewId, active } = validateArgs(c.setActive.args, args);
        if (!ownsView(tabId, ctx, viewId)) return ipcOk(undefined);
        registry.setActive({ tabId, active });
        return ipcOk(undefined);
      },

      navigate: (args: unknown, ctx) => {
        const { tabId, url } = validateArgs(c.navigate.args, args);
        if (!ownsView(tabId, ctx)) return ipcOk(undefined);
        registry.navigate({ tabId, url });
        return ipcOk(undefined);
      },

      goBack: (args: unknown, ctx) => {
        const { tabId } = validateArgs(c.goBack.args, args);
        if (!ownsView(tabId, ctx)) return ipcOk(undefined);
        registry.goBack({ tabId });
        return ipcOk(undefined);
      },

      goForward: (args: unknown, ctx) => {
        const { tabId } = validateArgs(c.goForward.args, args);
        if (!ownsView(tabId, ctx)) return ipcOk(undefined);
        registry.goForward({ tabId });
        return ipcOk(undefined);
      },

      reload: (args: unknown, ctx) => {
        const { tabId, ignoreCache } = validateArgs(c.reload.args, args);
        if (!ownsView(tabId, ctx)) return ipcOk(undefined);
        registry.reload({ tabId, ignoreCache });
        return ipcOk(undefined);
      },

      find: (args: unknown, ctx) => {
        const { tabId, text, forward, next } = validateArgs(c.find.args, args);
        const page = ownsView(tabId, ctx) ? registry.get(tabId)?.view.webContents : undefined;
        if (page) findInPage(page, text, forward, next);
        return ipcOk(undefined);
      },

      zoom: (args: unknown, ctx) => {
        const { tabId, direction } = validateArgs(c.zoom.args, args);
        const page = ownsView(tabId, ctx) ? registry.get(tabId)?.view.webContents : undefined;
        if (page) sendViewEvent(tabId, "zoomChanged", { percent: zoomPage(page, direction) });
        return ipcOk(undefined);
      },

      print: (args: unknown, ctx) => {
        const { tabId } = validateArgs(c.print.args, args);
        const page = ownsView(tabId, ctx) ? registry.get(tabId)?.view.webContents : undefined;
        if (page) printPage(page);
        return ipcOk(undefined);
      },

      answerLogin: (args: unknown, ctx) => {
        const { tabId, id, username, password } = validateArgs(c.answerLogin.args, args);
        if (!ownsView(tabId, ctx)) return ipcOk(undefined);
        logins.answer(
          tabId,
          id,
          username === undefined ? null : { username, password: password ?? "" },
        );
        return ipcOk(undefined);
      },

      openDevTools: (args: unknown, ctx) => {
        const { tabId } = validateArgs(c.openDevTools.args, args);
        if (!ownsView(tabId, ctx)) return ipcOk(undefined);
        const { open } = registry.openDevTools({ tabId });
        sendViewEvent(tabId, "devtoolsToggled", { open });
        return ipcOk(undefined);
      },

      setDevToolsBounds: (args: unknown, ctx) => {
        const { tabId, viewId, x, y, width, height } = validateArgs(c.setDevToolsBounds.args, args);
        if (!ownsView(tabId, ctx, viewId)) return ipcOk(undefined);
        registry.setDevToolsBounds({ tabId, x, y, width, height });
        return ipcOk(undefined);
      },

      recordChunk: async (args: unknown) => {
        const { recordingId, bytes } = validateArgs(c.recordChunk.args, args);
        await browserRecordings()?.append(recordingId, bytes);
        return ipcOk(undefined);
      },

      recordFinish: async (args: unknown) => {
        const { recordingId, seconds, ended, frames } = validateArgs(c.recordFinish.args, args);
        await browserRecordings()?.finish(recordingId, seconds, ended, frames);
        return ipcOk(undefined);
      },

      suspendAll: async (args: unknown, ctx) => {
        const { captureSnapshot } = validateArgs(c.suspendAll.args, args);
        if (!ctx?.sender) return ipcOk(undefined);
        const capturing = new Map(owners);
        const snapshots = await registry.suspendAll({ captureSnapshot, windowId: ctx.sender.id });
        for (const { tabId, dataUrl } of snapshots) {
          const owner = capturing.get(tabId);
          if (owner) sendViewEvent(tabId, "snapshot", { kind: "set", dataUrl }, owner);
        }
        return ipcOk(undefined);
      },

      resumeAll: (args: unknown, ctx) => {
        validateArgs(c.resumeAll.args, args);
        if (!ctx?.sender) return ipcOk(undefined);
        for (const tabId of registry.resumeAll(ctx.sender.id)) {
          sendViewEvent(tabId, "snapshot", { kind: "cleared" });
        }
        return ipcOk(undefined);
      },
    },

    listen: {
      navigated: {},
      loadingChanged: {},
      loadFailureChanged: {},
      refused: {},
      closed: {},
      titleUpdated: {},
      snapshot: {},
      devtoolsToggled: {},
      faviconUpdated: {},
      focused: {},
      found: {},
      zoomChanged: {},
      openTab: {},
      loginRequested: {},
      downloaded: {},
    },
  });

  if (!channelDeps) return;

  const { promptManager, workspaceStorage, globalStorage } = channelDeps;
  const remembered = (workspaceId: string) => {
    if (channelDeps.profiles) {
      workspaceStorage.keepProfilePermissions(workspaceId, channelDeps.profiles());
    }
    return workspaceStorage.listOriginPermissions(workspaceId);
  };

  register("browserPermission", {
    call: {
      respond: (args: unknown) => {
        const { promptId, decision, remember } = validateArgs(bp.respond.args, args);
        promptManager.respond(promptId, decision, remember);
        return ipcOk(undefined);
      },

      cancel: (args: unknown) => {
        const { promptId } = validateArgs(bp.cancel.args, args);
        promptManager.cancel(promptId);
        return ipcOk(undefined);
      },

      listRemembered: (args: unknown) => {
        const { workspaceId } = validateArgs(bp.listRemembered.args, args);
        if (workspaceId) {
          if (!workspaceStorage.isOpen(workspaceId)) {
            return ipcOk([]);
          }
          const rows = remembered(workspaceId);
          return ipcOk(
            rows.map((r) => ({
              workspaceId,
              origin: r.origin,
              permission:
                r.permission as import("../../../shared/security/browser-permissions").BrowserPermissionKind,
              decision: r.decision,
              profile: r.profile,
            })),
          );
        }

        const workspaces = globalStorage.listWorkspaces();
        const result: {
          workspaceId: string;
          origin: string;
          permission: import("../../../shared/security/browser-permissions").BrowserPermissionKind;
          decision: "allow" | "block";
          profile: string;
        }[] = [];
        for (const ws of workspaces) {
          if (!workspaceStorage.isOpen(ws.id)) continue;
          const rows = remembered(ws.id);
          for (const r of rows) {
            result.push({
              workspaceId: ws.id,
              origin: r.origin,
              permission:
                r.permission as import("../../../shared/security/browser-permissions").BrowserPermissionKind,
              decision: r.decision,
              profile: r.profile,
            });
          }
        }
        return ipcOk(result);
      },

      revoke: (args: unknown) => {
        const { workspaceId, origin, permission, profile } = validateArgs(bp.revoke.args, args);
        if (workspaceStorage.isOpen(workspaceId)) {
          workspaceStorage.deleteOriginPermission(workspaceId, origin, permission, profile ?? "");
          promptManager.rememberedChanged(workspaceId);
        }
        return ipcOk(undefined);
      },
    },

    listen: {
      prompt: {},
    },
  });
}
