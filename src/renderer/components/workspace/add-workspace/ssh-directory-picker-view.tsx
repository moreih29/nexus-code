import { useCallback, useEffect, useImperativeHandle, useState } from "react";
import { useTranslation } from "react-i18next";
import { normaliseError } from "../../../hooks/use-ipc-action";
import { surfaceError } from "../../../services/error-surface/surface-error";
import {
  browseSshSession,
  closeSshBrowseSession,
  createSshWorkspace,
  createWslWorkspace,
  recordSshBookmark,
} from "../../../services/workspace";
import { ErrorNotice } from "./error-notice";
import { FolderBrowserView } from "./folder-browser-view";
import { type BrowseFolder, FolderFailure, isHiddenName } from "./folder-listing";
import type { SshDirectoryPickerViewProps } from "./types";
import { useFolderBrowser } from "./use-folder-browser";

const SESSION_FATAL_CODES = new Set([
  "ssh.session-expired",
  "ssh.connect-failed",
  "ssh.auth-failed",
]);

function parentPath(path: string): string | undefined {
  const clean = path.replace(/\/+$/, "");
  if (clean === "") return undefined;
  return clean.slice(0, clean.lastIndexOf("/")) || "/";
}

function browseFailure(error: unknown): FolderFailure {
  const appError = normaliseError(error);
  const surface = surfaceError(appError, { surface: "inline" });
  const kind =
    appError.code === "ssh.path-not-found"
      ? "missing"
      : appError.code && SESSION_FATAL_CODES.has(appError.code)
        ? "ended"
        : "failed";
  return new FolderFailure(
    kind,
    surface.surface === "inline" ? surface.userMessage : appError.message,
  );
}

export interface SshDirectoryPickerHandle {
  submit(): void;
}

export function SshDirectoryPickerView({
  session,
  onWorkspaceCreated,
  onClose,
  onBack,
  onAddPhaseChange,
  ref,
}: SshDirectoryPickerViewProps & {
  readonly ref?: React.Ref<SshDirectoryPickerHandle>;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { sessionId, initialPath } = session;

  const [addPhase, setAddPhase] = useState<"idle" | "creating">("idle");
  const [addErrorHuman, setAddErrorHuman] = useState<string | null>(null);

  const browse = useCallback<BrowseFolder>(
    async ({ path = initialPath, hidden }) => {
      const result = await browseSshSession(sessionId, path).catch((error: unknown) => {
        throw browseFailure(error);
      });
      if (!result.ok) throw browseFailure(result);
      const { entries, truncated } = result.value;
      return {
        path,
        parent: parentPath(path),
        home: initialPath,
        entries: hidden ? entries : entries.filter(({ name }) => !isHiddenName(name)),
        truncated,
      };
    },
    [sessionId, initialPath],
  );
  const browser = useFolderBrowser({ browse, start: initialPath, connection: sessionId });

  async function handleAddWorkspace(): Promise<void> {
    if (addDisabled) return;
    setAddPhase("creating");
    setAddErrorHuman(null);
    const folder = await browser.settle();
    if (!folder) {
      setAddPhase("idle");
      return;
    }
    if ("distro" in session) {
      await addWslWorkspace(session.distro, folder.path);
      return;
    }
    try {
      const result = await createSshWorkspace({
        host: session.host,
        user: session.user,
        port: session.port,
        identityFile: session.identityFile,
        remotePath: folder.path,
        authMode: "interactive",
        sshBrowseSessionId: sessionId,
      });

      if (!result.ok) {
        setAddPhase("idle");
        presentAddError(result);
        return;
      }

      await recordSshBookmark({
        id: crypto.randomUUID(),
        absPath: folder.path,
        connectionProfileId: session.connectionProfileId,
      }).catch(() => {});

      await onWorkspaceCreated(result.value);
      onClose();
    } catch (error) {
      presentAddError(error);
      setAddPhase("idle");
    }
  }

  function presentAddError(error: unknown): void {
    const surface = surfaceError(normaliseError(error), { surface: "inline" });
    setAddErrorHuman(surface.surface === "inline" ? surface.userMessage : null);
  }

  async function addWslWorkspace(distro: string, remotePath: string): Promise<void> {
    try {
      const result = await createWslWorkspace({ distro, remotePath });
      if (!result.ok) {
        setAddPhase("idle");
        presentAddError(result);
        return;
      }
      await onWorkspaceCreated(result.value);
      onClose();
    } catch (error) {
      presentAddError(error);
      setAddPhase("idle");
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional mount-only cleanup
  useEffect(() => {
    return () => {
      void closeSshBrowseSession(sessionId);
    };
  }, []);

  const addDisabled =
    addPhase === "creating" || browser.listing === null || browser.error?.kind === "ended";

  useEffect(() => {
    onAddPhaseChange(addPhase, addDisabled);
  }, [addPhase, addDisabled, onAddPhaseChange]);

  useImperativeHandle(ref, () => ({
    submit: () => {
      void handleAddWorkspace();
    },
  }));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <FolderBrowserView
        browser={browser}
        heading={
          <div className="truncate text-app-body-emphasis text-foreground">
            {"distro" in session
              ? t("wsl.identity", { distro: session.distro })
              : session.user
                ? `${session.user}@${session.host}`
                : session.host}
          </div>
        }
        placeholder="/home/user/project"
        disabled={addPhase === "creating"}
        endedHint={
          <p className="text-center text-app-ui-sm text-muted-foreground">
            <button
              type="button"
              onClick={onBack}
              className="underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            >
              ‹ {t("action.back")}
            </button>{" "}
            {t("sshPicker.to_reconnect")}
          </p>
        }
      />

      {addErrorHuman ? (
        <ErrorNotice message={addErrorHuman} className="shrink-0 px-2 py-2" />
      ) : null}
    </div>
  );
}
