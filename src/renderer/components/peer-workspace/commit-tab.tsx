import { Tabs } from "radix-ui";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PeerWorkspace } from "../../../shared/fs/peer-url";
import type { IpcResult } from "../../../shared/ipc/result";
import { type PeerCommitTab, peerTabId } from "../../state/stores/peer-workspace";
import { cn } from "../../utils/cn";
import { CommitFileButton, CommitView } from "../editor/commit-view";
import {
  type PeerCommit,
  type PeerCommitPatch,
  readPeerCommit,
  readPeerCommitPatch,
} from "./commit-model";
import { PeerReadOnlyBadge } from "./labels";
import { PeerPatchView } from "./patch-view";
import { peerSearchErrorKey } from "./search-model";

function useCommitRead<T>(
  enabled: boolean,
  rejoin: number,
  read: (signal: AbortSignal) => Promise<IpcResult<T>>,
) {
  const [result, setResult] = useState<IpcResult<T> | null>(null);
  const attempt = useEffectEvent((signal: AbortSignal) => {
    if (result?.ok) return;
    void read(signal).then(
      (next) => {
        if (!signal.aborted) setResult(next);
      },
      () => {},
    );
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry failed reads on reconnect
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    attempt(controller.signal);
    return () => controller.abort();
  }, [enabled, rejoin]);
  return result;
}

export function PeerCommitTabBody({
  target,
  tab,
  selected,
  canRead,
  updateNeeded,
  rejoin,
  onClose,
}: {
  target: PeerWorkspace;
  tab: PeerCommitTab;
  selected: boolean;
  canRead: boolean;
  updateNeeded: boolean;
  rejoin: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const show = canRead && selected;
  const result = useCommitRead(show, rejoin, (signal) => readPeerCommit(target, tab.hash, signal));
  const detail = result?.ok ? result.value : null;
  const missing = !updateNeeded && result?.ok === false && result.kind === "not-found";
  const text = updateNeeded
    ? t("peerWorkspace.updateNeeded")
    : missing
      ? t("editor.commit_not_found", { sha: tab.hash.slice(0, 7) })
      : result && !result.ok
        ? t(peerSearchErrorKey(result.kind))
        : detail
          ? null
          : t(show ? "editor.loading_commit" : "peerWorkspace.connectionUnavailable");

  return (
    <Tabs.Content
      forceMount
      value={encodeURIComponent(peerTabId(tab))}
      className={cn("min-h-0 flex-1 flex-col", selected ? "flex" : "hidden")}
    >
      <CommitView
        sha={detail?.hash ?? tab.hash}
        subject={tab.subject}
        badge={<PeerReadOnlyBadge />}
        message={text === null ? null : { text, ...(missing && { onClose }) }}
        detail={detail}
        renderFile={(file, index) => (
          <PeerCommitFile
            target={target}
            commit={tab.hash}
            file={file}
            initialOpen={index === 0}
            canRead={show}
            rejoin={rejoin}
          />
        )}
      />
    </Tabs.Content>
  );
}

function PeerCommitFile({
  target,
  commit,
  file,
  initialOpen,
  canRead,
  rejoin,
}: {
  target: PeerWorkspace;
  commit: string;
  file: PeerCommit["files"][number];
  initialOpen: boolean;
  canRead: boolean;
  rejoin: number;
}) {
  const [expanded, setExpanded] = useState(initialOpen);
  const patch = useCommitRead(canRead && expanded, rejoin, (signal) =>
    readPeerCommitPatch(target, commit, file.path, signal),
  );
  return (
    <>
      <CommitFileButton
        file={file}
        expanded={expanded}
        onClick={() => setExpanded((previous) => !previous)}
      />
      {expanded && <PeerCommitFilePatch result={patch} canRead={canRead} />}
    </>
  );
}

export function PeerCommitFilePatch({
  result,
  canRead,
}: {
  result: IpcResult<PeerCommitPatch> | null;
  canRead: boolean;
}) {
  const { t } = useTranslation();
  if (!result?.ok) {
    const key = result
      ? result.kind === "not-found"
        ? "peerWorkspace.gitChangeMissing"
        : peerSearchErrorKey(result.kind)
      : canRead
        ? "editor.loading_diff"
        : "peerWorkspace.connectionUnavailable";
    return (
      <p role="status" className="px-2 py-1 text-muted-foreground">
        {t(key)}
      </p>
    );
  }
  const { binary, truncated, hunks } = result.value;
  return <PeerPatchView hunks={hunks} binary={binary} truncated={truncated} embedded />;
}
