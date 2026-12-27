import type { WebContents, WebPreferences } from "electron";
import { createLogger } from "../../../shared/log/main";
import {
  classifyPermission,
  isKnownPermission,
} from "../../../shared/security/browser-permissions";
import {
  isBuiltinPdfViewerUrl,
  isNavigationSchemeAllowed,
  isPopupNavigationAllowed,
  isSubframeNavigationAllowed,
} from "../../../shared/security/navigation-allowlist";
import { excludeFromBroadcast } from "../../infra/ipc-router/index";
import { UserActivation, watchActivation } from "../window/activation";
import { canNavigateLocalFrame } from "./local-files";
import { resolvePermission } from "./permission-policy";
import type { BrowserPermissionPromptManager } from "./permission-prompt-manager";

const logger = createLogger("browser-security");

export function buildBrowserTabWebPreferences(partition: string): WebPreferences {
  return {
    partition,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
  };
}

export interface PermissionHandlerDeps {
  getGlobalGrant(permission: string): boolean;
  getRemembered(
    workspaceId: string,
    origin: string,
    permission: string,
    profile: string,
  ): "allow" | "block" | null;
  promptManager: BrowserPermissionPromptManager;
  mediaAllowed?(mediaTypes: readonly string[]): void;
}

export function evaluatePermission(
  workspaceId: string,
  origin: string,
  permission: string,
  deps: Pick<PermissionHandlerDeps, "getGlobalGrant" | "getRemembered">,
  profile = "",
): "allow" | "block" | "ask" {
  const classification = classifyPermission(permission);

  if (classification === "auto") {
    return "allow";
  }

  if (classification === "blocked") {
    return "block";
  }

  return resolvePermission({
    globalAllowed: deps.getGlobalGrant(permission),
    remembered: deps.getRemembered(workspaceId, origin, permission, profile),
    isKnownPermission: isKnownPermission(permission),
  });
}

export function installPermissionHandler(
  session: import("electron").Session,
  deps?: PermissionHandlerDeps,
  workspace: string | ((webContents: WebContents) => string) = "",
  headless: (webContents: WebContents | null) => boolean = () => false,
  profile = "",
): void {
  if (!deps) {
    const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write"]);
    session.setPermissionRequestHandler((webContents, permission, callback) => {
      const allowed = !headless(webContents) && ALLOWED_PERMISSIONS.has(permission);
      if (!allowed) {
        logger.warn(`[permission] denied: ${permission}`);
      }
      callback(allowed);
    });
    return;
  }

  const { getGlobalGrant, getRemembered, promptManager } = deps;
  const workspaceOf = (webContents: WebContents): string =>
    typeof workspace === "string" ? workspace : workspace(webContents);

  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (headless(webContents)) return permission === "fullscreen";
    const origin = safeGetOrigin(webContents, requestingOrigin, details);
    if (origin === null || webContents === null) return false;

    const decision = evaluatePermission(
      workspaceOf(webContents),
      origin,
      permission,
      { getGlobalGrant, getRemembered },
      profile,
    );
    return decision === "allow";
  });

  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (headless(webContents)) {
      if (permission === "fullscreen") {
        callback(true);
        return;
      }
      logger.warn(`[permission] denied in a headless tab: ${permission}`);
      callback(false);
      return;
    }
    const origin = safeGetOrigin(webContents, undefined, details);
    if (origin === null) {
      logger.warn(`[permission] denied: unparseable origin for ${permission}`);
      callback(false);
      return;
    }

    const workspaceId = workspaceOf(webContents);
    const decision = evaluatePermission(
      workspaceId,
      origin,
      permission,
      { getGlobalGrant, getRemembered },
      profile,
    );

    if (decision === "ask") {
      disposePromptsWithPage(webContents, promptManager);
    }
    promptManager.handlePermissionRequest(
      { workspaceId, origin, permission, webContentsId: webContents.id, decision, profile },
      (allow) => {
        callback(allow);
        if (allow && permission === "media" && "mediaTypes" in details) {
          deps.mediaAllowed?.(details.mediaTypes ?? []);
        }
      },
    );
  });
}

const promptLifetimeTracked = new Set<number>();

function disposePromptsWithPage(
  webContents: WebContents,
  promptManager: BrowserPermissionPromptManager,
): void {
  const id = webContents.id;
  if (promptLifetimeTracked.has(id)) return;
  promptLifetimeTracked.add(id);
  webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      promptManager.disposeByWebContents(id);
    }
  });
  webContents.once("destroyed", () => {
    promptLifetimeTracked.delete(id);
    promptManager.disposeByWebContents(id);
  });
}

const ABOUT_BLANK = "about:blank";

const CHILD_PAGE_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
} as const;

export function opensInTab(disposition: string): boolean {
  return disposition === "foreground-tab" || disposition === "background-tab";
}

export const POPUP_ACTIVATION_MS = 5_000;

export function installNavigationGuards(
  webContents: WebContents,
  onNavigate?: (url: string) => void,
  onPopup?: (popup: import("electron").BrowserWindow) => void,
  popup = false,
  unseen: () => boolean = () => false,
  asTab?: (url: string) => ((contents: WebContents) => void) | null,
): void {
  const allowed = popup ? isPopupNavigationAllowed : isNavigationSchemeAllowed;
  excludeFromBroadcast(webContents);

  webContents.on("will-navigate", (event, url) => {
    if (
      !allowed(url) ||
      (url.startsWith("file:") && event.initiator && event.initiator !== webContents.mainFrame)
    ) {
      event.preventDefault();
      logger.warn("[will-navigate] blocked");
      return;
    }
    onNavigate?.(url);
  });

  webContents.on("will-frame-navigate", (details) => {
    const { url, isMainFrame } = details;

    if (isMainFrame) return;

    if (url === ABOUT_BLANK) return;

    if (isBuiltinPdfViewerUrl(url)) return;

    if (
      !isSubframeNavigationAllowed(url) &&
      !canNavigateLocalFrame(webContents, url, details.frame, details.initiator)
    ) {
      details.preventDefault();
      logger.warn("[will-frame-navigate] blocked");
    }
  });
  webContents.on("will-redirect", (details) => {
    if (details.url.startsWith("file:") && (popup || !details.isMainFrame)) {
      details.preventDefault();
    }
  });

  const activation = new UserActivation(Date.now, POPUP_ACTIVATION_MS);
  watchActivation(webContents, activation);
  webContents.setWindowOpenHandler(({ url, disposition }) => {
    if (isPopupNavigationAllowed(url) && !activation.take()) {
      logger.warn("[window-open] blocked without user input");
      return { action: "deny" };
    }
    const adopt =
      (opensInTab(disposition) || unseen()) && isPopupNavigationAllowed(url) ? asTab?.(url) : null;
    if (adopt) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: { webPreferences: CHILD_PAGE_PREFERENCES },
        createWindow: (options) => {
          const { webContents: page } = options as { webContents: WebContents };
          adopt(page);
          return page;
        },
      };
    }
    if (isPopupNavigationAllowed(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          ...(unseen() ? { show: false } : {}),
          webPreferences: CHILD_PAGE_PREFERENCES,
        },
      };
    }
    logger.warn("[window-open] blocked");
    return { action: "deny" };
  });

  webContents.on("did-create-window", (childWindow) => {
    onPopup?.(childWindow);
    installNavigationGuards(childWindow.webContents, undefined, onPopup, true, unseen);
  });
}

interface PermissionSource {
  isMainFrame?: boolean;
  requestingUrl?: string;
  securityOrigin?: string;
}

function safeGetOrigin(
  webContents: WebContents | null,
  requestingOrigin?: string,
  details?: PermissionSource,
): string | null {
  if (!webContents) return null;
  try {
    const source = requestingOrigin || details?.securityOrigin || details?.requestingUrl;
    const url = source || (details?.isMainFrame === false ? undefined : webContents.getURL());
    if (!url) return null;
    const origin = new URL(url).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}
