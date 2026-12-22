import type { WebContents } from "electron";
import type { GlobalStorage } from "../../infra/storage/global-storage";
import type { WorkspaceStorage } from "../../infra/storage/workspace-storage";
import { type BrowserChannelDeps, registerBrowserChannel } from "./ipc";
import type { BrowserPermissionPromptManager } from "./permission-prompt-manager";
import { BrowserTabRegistry } from "./registry";
import type { BrowserAddressResolver } from "./registry-support";
import type { PermissionHandlerDeps } from "./security";

let registry: BrowserTabRegistry | null = null;
const createListeners = new Set<(tabId: string, contents: WebContents) => void>();
const openedListeners = new Set<(openerTabId: string, tabId: string, url: string) => void>();
let addressResolver: BrowserAddressResolver | null = null;

export interface BrowserFeatureDeps {
  readonly permissionDeps?: PermissionHandlerDeps;
  readonly promptManager?: BrowserPermissionPromptManager;
  readonly workspaceStorage?: WorkspaceStorage;
  readonly globalStorage?: GlobalStorage;
  readonly profiles?: () => readonly string[];
}

export function initBrowserFeature(deps?: BrowserFeatureDeps): void {
  registry = new BrowserTabRegistry(deps?.permissionDeps);
  for (const listener of createListeners) registry.onCreate(listener);
  for (const listener of openedListeners) registry.onOpened(listener);
  registry.setAddressResolver(addressResolver);

  let channelDeps: BrowserChannelDeps | undefined;
  if (deps?.promptManager && deps.workspaceStorage && deps.globalStorage) {
    channelDeps = {
      promptManager: deps.promptManager,
      workspaceStorage: deps.workspaceStorage,
      globalStorage: deps.globalStorage,
      profiles: deps.profiles,
    };
  }

  registerBrowserChannel(registry, channelDeps);
}

export function setBrowserAddressResolver(resolver: BrowserAddressResolver | null): void {
  addressResolver = resolver;
  registry?.setAddressResolver(resolver);
}

export function getBrowserRegistry(): BrowserTabRegistry | null {
  return registry;
}

export function onBrowserTabCreated(
  listener: (tabId: string, contents: WebContents) => void,
): () => void {
  createListeners.add(listener);
  const stop = registry?.onCreate(listener);
  return () => {
    createListeners.delete(listener);
    stop?.();
  };
}

export function onBrowserTabOpened(
  listener: (openerTabId: string, tabId: string, url: string) => void,
): () => void {
  openedListeners.add(listener);
  const stop = registry?.onOpened(listener);
  return () => {
    openedListeners.delete(listener);
    stop?.();
  };
}

export function registerBrowserCloser(manager: {
  setBrowserCloser(closer: (workspaceId: string) => Promise<void>): void;
}): void {
  manager.setBrowserCloser(async (workspaceId: string) => {
    const reg = registry;
    if (reg) {
      const tabIds = reg.listByWorkspace(workspaceId);
      for (const tabId of tabIds) {
        reg.destroy({ tabId });
      }
      reg.closePopups(workspaceId);
    }
  });
}
