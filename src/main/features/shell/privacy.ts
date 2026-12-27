import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { app, shell, systemPreferences } from "electron";
import { ipcContract } from "../../../shared/ipc/contract";
import {
  isMediaPrivacyKind,
  type MediaPrivacyKind,
  type PrivacyItem,
  type PrivacyKind,
  type PrivacyStatus,
} from "../../../shared/system/privacy";
import { validateArgs } from "../../infra/ipc-router/index";

const MAC_PRIVACY = "x-apple.systempreferences:com.apple.preference.security?Privacy_";

const PRIVACY_SETTINGS: Partial<Record<NodeJS.Platform, Partial<Record<PrivacyKind, string>>>> = {
  darwin: {
    microphone: `${MAC_PRIVACY}Microphone`,
    camera: `${MAC_PRIVACY}Camera`,
    screen: `${MAC_PRIVACY}ScreenCapture`,
    location: `${MAC_PRIVACY}LocationServices`,
    localNetwork: `${MAC_PRIVACY}LocalNetwork`,
    filesAndFolders: `${MAC_PRIVACY}FilesAndFolders`,
    automation: `${MAC_PRIVACY}Automation`,
    notifications: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  },
  win32: {
    microphone: "ms-settings:privacy-microphone",
    camera: "ms-settings:privacy-webcam",
    location: "ms-settings:privacy-location",
    notifications: "ms-settings:notifications",
  },
};

const GUARDED_HOME_FOLDERS = [
  "Desktop",
  "Documents",
  "Downloads",
  "Library/Mobile Documents",
  "Library/CloudStorage",
];

export function privacySettingsUrl(
  kind: PrivacyKind,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return PRIVACY_SETTINGS[platform]?.[kind];
}

export async function openPrivacySettings(args: unknown): Promise<void> {
  const { kind } = validateArgs(ipcContract.system.call.openPrivacySettings.args, args);
  const url = privacySettingsUrl(kind);
  if (url) await shell.openExternal(url);
}

function privacyStatus(kind: PrivacyKind, platform: NodeJS.Platform): PrivacyStatus | null {
  if (!isMediaPrivacyKind(kind) && kind !== "screen") return null;
  const status = systemPreferences.getMediaAccessStatus(kind);
  if (status === "granted") return "granted";
  if (status === "denied" || status === "restricted") return "denied";
  return status === "not-determined" && platform === "darwin" && kind !== "screen"
    ? "not-asked"
    : null;
}

export function privacyItems(platform: NodeJS.Platform = process.platform): PrivacyItem[] {
  const kinds = Object.keys(PRIVACY_SETTINGS[platform] ?? {}) as PrivacyKind[];
  return kinds.map((kind) => ({ kind, status: privacyStatus(kind, platform) }));
}

export async function requestMediaAccess(args: unknown): Promise<void> {
  const { kind } = validateArgs(ipcContract.system.call.requestMediaAccess.args, args);
  if (process.platform === "darwin") await systemPreferences.askForMediaAccess(kind);
}

function usesFakeMedia(): boolean {
  return app.commandLine.hasSwitch("use-fake-device-for-media-stream");
}

export async function microphoneAccess(): Promise<"granted" | "denied"> {
  if (process.platform !== "darwin" || usesFakeMedia()) return "granted";
  const status = systemPreferences.getMediaAccessStatus("microphone");
  if (status === "granted") return "granted";
  if (status === "not-determined") {
    return (await systemPreferences.askForMediaAccess("microphone")) ? "granted" : "denied";
  }
  return "denied";
}

export function deniedMedia(mediaTypes: readonly string[]): MediaPrivacyKind[] {
  if ((process.platform !== "darwin" && process.platform !== "win32") || usesFakeMedia()) return [];
  const kinds: MediaPrivacyKind[] = [];
  if (mediaTypes.includes("audio")) kinds.push("microphone");
  if (mediaTypes.includes("video")) kinds.push("camera");
  return kinds.filter((kind) => {
    const status = systemPreferences.getMediaAccessStatus(kind);
    return status === "denied" || status === "restricted";
  });
}

export function isGuardedFolder(absPath: string, home: string = os.homedir()): boolean {
  const target = path.posix.normalize(absPath);
  return [...GUARDED_HOME_FOLDERS.map((name) => path.posix.join(home, name)), "/Volumes"].some(
    (folder) => target === folder || target.startsWith(`${folder}/`),
  );
}

export async function isFolderBlocked(
  absPath: string,
  readdir: (absPath: string) => Promise<unknown> = fs.readdir,
  platform: NodeJS.Platform = process.platform,
  home?: string,
): Promise<boolean> {
  if (platform !== "darwin" || !isGuardedFolder(absPath, home)) return false;
  try {
    await readdir(absPath);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function folderBlockedHandler(args: unknown): Promise<boolean> {
  return isFolderBlocked(validateArgs(ipcContract.system.call.folderBlocked.args, args).absPath);
}
