import i18next from "i18next";
import { useEffect, useState } from "react";
import { FS_ERROR, hasFsErrorCode } from "../../../shared/fs/errors";
import type { MediaPrivacyKind, PrivacyKind } from "../../../shared/system/privacy";
import { showToast, type ToastAction } from "../../components/ui/toast";
import { ipcCallResult } from "../../ipc/client";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import { fsErrorReason } from "../../utils/file-error";
import { isMac } from "../../utils/platform";

const MEDIA_DENIED = {
  microphone: "common:systemPrivacy.microphone",
  camera: "common:systemPrivacy.camera",
} as const;

export function openPrivacySettings(kind: PrivacyKind): void {
  void ipcCallResult("system", "openPrivacySettings", { kind });
}

export function privacySettingsAction(kind: PrivacyKind): ToastAction {
  return {
    label: i18next.t("common:systemPrivacy.openSettings"),
    dedupeKey: `privacy-settings:${kind}`,
    onAction: () => openPrivacySettings(kind),
  };
}

export function tellMediaDenied(kind: MediaPrivacyKind): void {
  showToast({
    kind: "error",
    message: i18next.t(MEDIA_DENIED[kind]),
    actions: [privacySettingsAction(kind)],
  });
}

export async function isFolderBlocked(
  workspaceId: string,
  absPath: string,
  error: string,
): Promise<boolean> {
  const workspace = useWorkspacesStore.getState().workspaces.find((w) => w.id === workspaceId);
  if (!isMac() || workspace?.location.kind !== "local") return false;
  if (!hasFsErrorCode(error, FS_ERROR.PERMISSION_DENIED)) return false;
  const result = await ipcCallResult("system", "folderBlocked", { absPath });
  return result.ok && result.value;
}

export function useFolderBlocked(
  workspaceId: string,
  absPath: string,
  error: string | undefined,
): boolean {
  const [blockedError, setBlockedError] = useState<string | null>(null);
  useEffect(() => {
    if (!error) return;
    let current = true;
    void isFolderBlocked(workspaceId, absPath, error).then((blocked) => {
      if (current) setBlockedError(blocked ? error : null);
    });
    return () => {
      current = false;
    };
  }, [workspaceId, absPath, error]);
  return error !== undefined && blockedError === error;
}

export async function tellFolderUnread(
  workspaceId: string,
  absPath: string,
  error: string,
): Promise<void> {
  const blocked = await isFolderBlocked(workspaceId, absPath, error);
  showToast({
    kind: "error",
    message: blocked ? i18next.t("common:systemPrivacy.folder") : fsErrorReason(error),
    ...(blocked ? { actions: [privacySettingsAction("filesAndFolders")] } : {}),
  });
}
