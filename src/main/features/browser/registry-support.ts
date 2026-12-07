import type { BrowserWindow, WebContentsView } from "electron";
import { createLogger } from "../../../shared/log/main";

export const logger = createLogger("browser-registry");

export type BrowserHostWindow = Pick<
  BrowserWindow,
  "contentView" | "webContents" | "isDestroyed" | "isVisible" | "isMinimized"
>;

export interface TabEntry {
  view: WebContentsView;
  readonly win: BrowserHostWindow;
  readonly windowId: number;
  workspaceId: string;
  partition: string;
  loadFailure: BrowserLoadFailure | null;
  requestedUrl: string;
  navigationRequest: number;
  recoveryNavigationRequest: number | null;
  forwardedAddress: { requested: string; target: string } | null;
  active: boolean;
  lastBounds: CssBounds | null;
  devtoolsView: WebContentsView | null;
  devtoolsBounds: CssBounds | null;
  devtoolsOpen: boolean;
}

export interface CssBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserAddressResolver {
  rewrites(workspaceId: string, url: string): boolean;
  resolve(workspaceId: string, url: string): Promise<string>;
}

export interface BrowserLoadFailure {
  url: string;
  description: string;
  code?: number;
}

export interface SuspendSnapshot {
  tabId: string;
  dataUrl: string;
}
