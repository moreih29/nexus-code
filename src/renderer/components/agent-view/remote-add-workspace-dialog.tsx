import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RpcResult } from "../../../../packages/remote-protocol/src/rpc";
import { slashWindowsPath } from "../../../shared/fs/relative-path";
import type { RoomPeer } from "../../../shared/remote/room";
import { cutText } from "../../../shared/util/cut-text";
import { ipcCallResult } from "../../ipc/client";
import { remoteDisplayName } from "../../services/remote/display-name";
import { peerRejoins, peerServes, refreshPeerSessions } from "../../services/remote/room";
import { selectPeerWorkspace } from "../../state/operations/workspace-selection";
import { peerTargetId, usePeerWorkspaceStore } from "../../state/stores/peer-workspace";
import { openRemoteSession } from "../../state/stores/remote-view";
import { useUIStore } from "../../state/stores/ui";
import { basename } from "../../utils/path";
import { peerTarget } from "../peer-workspace/room";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { DialogHeader } from "../ui/dialog-header";
import { FolderBrowserView, FolderError } from "../workspace/add-workspace/folder-browser-view";
import { type BrowseFolder, FolderFailure } from "../workspace/add-workspace/folder-listing";
import { useFolderBrowser } from "../workspace/add-workspace/use-folder-browser";
import { RemoteNewMenu } from "./remote-new-menu";

export function RemoteAddWorkspaceDialog({
  peer,
  accountKey,
  online,
  served,
  onClose,
}: {
  peer: RoomPeer;
  accountKey: string;
  online: boolean;
  served: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [addError, setAddError] = useState<{ key: string; detail: string } | null>(null);
  const [added, setAdded] = useState<RpcResult<"workspace.create"> | null>(null);
  const nameId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const { id: deviceId } = peer;
  const enabled = online && served;
  const browse = useCallback<BrowseFolder>(
    async (query) => {
      const listFailed = t("agentView.remote.workspaceAdd.listFailed");
      const reply = await ipcCallResult("remote", "peerFoldersList", { deviceId, ...query }).catch(
        (error: unknown) => {
          throw new FolderFailure("failed", listFailed, String(error));
        },
      );
      if (reply.ok) return reply.value;
      throw new FolderFailure(
        reply.kind === "not-found" ? "missing" : "failed",
        listFailed,
        reply.message,
      );
    },
    [deviceId, t],
  );
  const browser = useFolderBrowser({
    browse,
    connection: enabled ? String(peerRejoins(peer)) : null,
  });

  useEffect(() => {
    if (selected !== undefined) nameInput.current?.focus();
  }, [selected]);

  const choose = async () => {
    const folder = await browser.settle();
    if (!folder) return;
    setName(
      cutText(basename(slashWindowsPath(folder.path).replace(/\/+$/, "")) || folder.path, 200),
    );
    setSelected(folder.path);
    setAddError(null);
  };

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const given = name.trim();
    if (!selected || !given || !enabled || busy) return;
    setBusy(true);
    setAddError(null);
    try {
      const reply = await ipcCallResult("remote", "peerWorkspaceCreate", {
        deviceId,
        path: selected,
        name: given,
      });
      if (reply.ok) {
        refreshPeerSessions(deviceId);
        setAdded(reply.value);
      } else {
        setAddError({
          key: reply.kind === "permission-denied" ? "addRefused" : "addFailed",
          detail: reply.message,
        });
      }
    } catch (error) {
      setAddError({ key: "addFailed", detail: String(error) });
    } finally {
      setBusy(false);
    }
  };

  const unavailable = !online
    ? t("agentView.remote.offlineTag")
    : !served
      ? t("agentView.remote.workspaceAdd.disabled")
      : null;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogHeader
        title={t("sidebar.add_workspace")}
        description={remoteDisplayName(peer.name)}
        close={!busy}
      />
      <div className="mt-4 flex flex-col gap-3 text-app-ui-sm">
        {unavailable && <p role="status">{unavailable}</p>}
        {added ? (
          <>
            <p role="status" className="text-muted-foreground">
              {t(
                added.created
                  ? "agentView.remote.workspaceAdd.added"
                  : "agentView.remote.workspaceAdd.exists",
              )}
            </p>
            <p className="break-all text-app-body-emphasis">{added.workspace.name}</p>
            <FolderPath path={added.workspace.path} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                {t("action.close")}
              </Button>
              {online && peerServes(peer, "chat.control") && (
                <RemoteNewMenu
                  peer={peer}
                  workspace={added.workspace}
                  chatsOnly
                  trigger={<Button size="sm">{t("chat.profile.newChat")}</Button>}
                  onOpenSession={(session) => {
                    onClose();
                    openRemoteSession(session);
                  }}
                />
              )}
              {online && peerServes(peer, "files") && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    onClose();
                    const target = peerTarget(accountKey, peer, added.workspace);
                    selectPeerWorkspace(target);
                    usePeerWorkspaceStore.getState().setFilesMode(peerTargetId(target), "tree");
                    useUIStore.getState().setPanelHidden("files", false);
                  }}
                >
                  {t("agentView.remote.workspaceAdd.openFiles")}
                </Button>
              )}
            </div>
          </>
        ) : selected !== undefined ? (
          <form className="flex flex-col gap-3" onSubmit={(event) => void add(event)}>
            <FolderPath path={selected} />
            <label htmlFor={nameId}>{t("agentView.remote.workspaceAdd.name")}</label>
            <input
              ref={nameInput}
              id={nameId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={200}
              disabled={busy}
              className="w-full rounded-(--radius-control) border border-border bg-background px-2 py-1 text-app-body outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            {addError && (
              <FolderError
                error={{
                  message: t(`agentView.remote.workspaceAdd.${addError.key}`),
                  detail: addError.detail,
                }}
                className="px-2 py-2"
              />
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setSelected(undefined)}
              >
                {t("action.back")}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!enabled || !name.trim() || busy}
                loading={busy}
              >
                {t("sidebar.add_workspace")}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <FolderBrowserView browser={browser} disabled={!enabled} listClassName="h-[40vh]" />
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                disabled={!enabled || browser.listing === null}
                onClick={() => void choose()}
              >
                {t("agentView.remote.workspaceAdd.choose")}
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function FolderPath({ path }: { path: string }) {
  return <p className="break-all font-mono text-app-micro text-muted-foreground">{path}</p>;
}
