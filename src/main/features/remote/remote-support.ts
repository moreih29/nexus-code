import { app, nativeImage, systemPreferences } from "electron";
import type { RpcNotificationParams } from "../../../../packages/remote-protocol/src";
import { RpcErrorCode } from "../../../../packages/remote-protocol/src";
import type { GitStatus } from "../../../shared/git/types";
import { type IpcResult, ipcErr, ipcOk } from "../../../shared/ipc/result";
import { createLogger } from "../../../shared/log/main";
import type { AccountKeyState } from "../../../shared/remote/account";
import { deviceLabel } from "../../../shared/remote/account";
import type { RoomState } from "../../../shared/remote/room";
import type { SystemStats } from "../../../shared/system/stats";
import type { PhonePushPolicy, RemoteAgentsPolicy } from "../../../shared/types/app-state";
import { broadcast } from "../../infra/ipc-router/index";
import type { CliDevice, CliServices } from "../cli/context";
import type { FsProvider } from "../fs/bridge/provider";
import type { Keychain } from "../keychain/gate";
import type { RemoteAccount } from "./account";
import { KeyError } from "./account-keys-support";
import { ServerError, SignedOutError, UnreachableError } from "./errors";
import type { RemoteFiles, ShrunkImage } from "./files-paths";
import type { RemoteRepository } from "./git";
import { flattenOnWhite } from "./image-flatten";
import type { RemoteNotes } from "./notes";
import { grantFailure } from "./peer-file-grants";
import type { PhonePushActivity } from "./phone-push";
import type { RemoteRoom } from "./room";
import { RpcFailure } from "./room";

const log = createLogger("remote-files");

export function signInOptions(): { loginHint?: string } {
  const loginHint = process.env.NEXUS_REMOTE_LOGIN_HINT?.trim();
  return loginHint ? { loginHint } : {};
}

export const MICROPHONE_SETTINGS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  win32: "ms-settings:privacy-microphone",
};

export async function microphoneAccess(): Promise<"granted" | "denied"> {
  if (process.platform !== "darwin") return "granted";
  if (app.commandLine.hasSwitch("use-fake-device-for-media-stream")) return "granted";
  const status = systemPreferences.getMediaAccessStatus("microphone");
  if (status === "granted") return "granted";
  if (status === "not-determined") {
    return (await systemPreferences.askForMediaAccess("microphone")) ? "granted" : "denied";
  }
  return "denied";
}

export async function ask<T>(question: () => Promise<T>): Promise<IpcResult<T>> {
  try {
    return ipcOk(await question());
  } catch (error) {
    if (error instanceof SignedOutError) return ipcErr("session-expired", error.message);
    if (error instanceof ServerError && error.status === 404) {
      return ipcErr("not-found", error.message);
    }
    if (error instanceof ServerError || error instanceof UnreachableError) {
      return ipcErr("unavailable", error.message);
    }
    throw error;
  }
}

export async function askPeer<T>(
  question: () => Promise<T>,
  onceOnly = false,
): Promise<IpcResult<T>> {
  try {
    return ipcOk(await question());
  } catch (error) {
    if (error instanceof RpcFailure) {
      const data = error.data as { outcome?: unknown } | undefined;
      if (onceOnly && data?.outcome === "rejected") return ipcErr("send-rejected", error.message);
      if (onceOnly && data?.outcome === "unknown") return ipcErr("send-unconfirmed", error.message);
      if (onceOnly && error.code === RpcErrorCode.InvalidParams) {
        return ipcErr("invalid-args", error.message);
      }
      const grant = grantFailure(error);
      if (grant) {
        return ipcErr(grant === "expired" ? "unavailable" : "permission-denied", error.message, {
          code: `grant-${grant}`,
        });
      }
      const kind =
        error.code === RpcErrorCode.NotFound
          ? "not-found"
          : error.code === RpcErrorCode.Forbidden
            ? "permission-denied"
            : error.code === RpcErrorCode.MethodNotFound
              ? "unsupported"
              : "unavailable";
      return ipcErr(kind, error.message);
    }
    throw error;
  }
}

export async function keyFlow<T = AccountKeyState>(flow: () => Promise<T>): Promise<IpcResult<T>> {
  try {
    return ipcOk(await flow());
  } catch (error) {
    if (error instanceof KeyError) {
      return ipcErr(error.failure, error.message, error.retryAt ? { retryAt: error.retryAt } : {});
    }
    throw error;
  }
}

function shrinkImage(bytes: Buffer, maxChars: number, maxEdge?: number): ShrunkImage {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const edge = Math.max(width, height);
  if (maxEdge !== undefined && edge <= maxEdge && bytes.length <= (maxChars * 3) / 4) {
    return "as-is";
  }
  let scale = maxEdge !== undefined && edge > maxEdge ? maxEdge / edge : 1;
  for (let tries = 0; tries < 6; tries++) {
    const drawn =
      scale === 1
        ? image
        : image.resize({ width: Math.max(1, Math.round(width * scale)), quality: "good" });
    const pixels = drawn.toBitmap();
    const opaque = flattenOnWhite(pixels)
      ? nativeImage.createFromBitmap(pixels, drawn.getSize())
      : drawn;
    const data = opaque.toJPEG(85).toString("base64");
    if (data.length <= maxChars) return { mediaType: "image/jpeg", data };
    scale *= Math.sqrt(maxChars / data.length) * 0.9;
  }
  return null;
}

export function imageShrinker(services: () => CliServices | null): RemoteFiles["shrink"] {
  return async (bytes, mediaType, maxChars, maxEdge) => {
    const shrunk = shrinkImage(bytes, maxChars, maxEdge);
    if (shrunk) return shrunk;
    const drawn = await services()
      ?.ui("chat.fitImage", {
        mediaType,
        data: bytes.toString("base64"),
        maxChars,
        ...(maxEdge !== undefined ? { maxEdge } : {}),
      })
      .catch((error: Error) => {
        log.warn(`a ${mediaType} preview was not drawn: ${error.message}`);
        return null;
      });
    return drawn ? { mediaType: drawn.mediaType, data: drawn.data } : null;
  };
}

export interface RemoteChannelOptions {
  keychain: Keychain;
  services: () => CliServices | null;
  allowControl: { get(): boolean; set(allowed: boolean): void };
  allowTerminal: { get(): boolean; set(allowed: boolean): void };
  legacyOutsideFiles?: () => boolean;
  agents: { get(): RemoteAgentsPolicy; set(policy: RemoteAgentsPolicy): void };
  phonePush: {
    get(): PhonePushPolicy;
    set(policy: PhonePushPolicy): void;
    activity: PhonePushActivity;
  };
  gitStatus?: (workspaceId: string) => Promise<GitStatus | null>;
  fs?: (workspaceId: string) => Promise<FsProvider>;
  repository?: (workspaceId: string) => Promise<RemoteRepository | null>;
  stats?: (workspaceId: string) => Promise<SystemStats | null>;
  theme?: () => string | undefined;

  notes?: RemoteNotes;
}

export async function roomDevices(
  room: () => RemoteRoom | null,
  roomState: () => RoomState,
  account: RemoteAccount,
  signal?: AbortSignal,
): Promise<CliDevice[] | null> {
  const current = room();
  if (!current || !(await current.waitUntilReady(signal)) || current !== room()) return null;
  const listed = await account.devices().catch(() => null);
  signal?.throwIfAborted();
  if (room() !== current || roomState().status !== "online") return null;
  const peers = roomState().peers;
  const self = account.state();
  const selfId = self.status === "signed-in" ? self.device.id : "";
  const known: {
    id: string;
    name: string;
    alias?: string | null;
    platform: string;
    lastSeenAt?: number;
  }[] = listed ?? [
    ...(self.status === "signed-in" ? [self.device] : []),
    ...peers.map((p) => ({
      id: p.id,
      name: p.hostName ?? p.name,
      alias: p.hostName ? p.name : null,
      platform: p.platform,
    })),
  ];
  return known.map((d) => {
    const peer = peers.find((p) => p.id === d.id);
    const isSelf = d.id === selfId;
    const hostName = peer ? peer.hostName : d.alias ? d.name : undefined;
    return {
      id: d.id,
      name: peer?.name ?? deviceLabel(d),
      ...(hostName ? { hostName } : {}),
      platform: d.platform,
      self: isSelf,
      online: isSelf || (peer?.online ?? false),
      ...(d.lastSeenAt !== undefined ? { lastSeen: d.lastSeenAt } : {}),
      serves: peer?.serves ?? [],
      ...(peer?.schema ? { schema: peer.schema } : {}),
    };
  });
}

export function peerUpdates(from: string, method: string, params: unknown): void {
  if (method === "chat.update") {
    broadcast("remote", "peerChatUpdate", {
      deviceId: from,
      update: params as RpcNotificationParams<"chat.update">,
    });
  } else if (method === "terminal.update") {
    broadcast("remote", "peerTerminalUpdate", {
      deviceId: from,
      update: params as RpcNotificationParams<"terminal.update">,
    });
  } else if (method === "sessions.update") {
    broadcast("remote", "peerSessionsUpdate", {
      deviceId: from,
      update: params as RpcNotificationParams<"sessions.update">,
    });
  }
}
