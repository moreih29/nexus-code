import i18next from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CommitDetail, CommitFileChange } from "../../../shared/git/types-operations";
import { createLogger } from "../../../shared/log/renderer";
import { ipcCallResult, unwrapGitResult } from "../../ipc/client";
import { closeTab, openDiffTab } from "../../state/operations/tabs";
import { useTabsStore } from "../../state/stores/tabs";
import { CommitFileButton, CommitView } from "./commit-view";

const log = createLogger("commit-tab");

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

interface CommitTabProps {
  workspaceId: string;
  sha: string;
  tabId: string;
}

interface CommitTabError {
  message: string;
  notFound: boolean;
}

export function CommitTab({ workspaceId, sha, tabId }: CommitTabProps) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<CommitTabError | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setDetail(null);
    setError(null);
    setLoading(true);

    ipcCallResult("git", "commitDetail", { workspaceId, sha }, { signal: controller.signal })
      .then((ipcRes) => {
        if (controller.signal.aborted) return;
        const nextDetail = unwrapGitResult(ipcRes);
        setDetail(nextDetail);
        useTabsStore.getState().setProcessTitle(workspaceId, tabId, nextDetail.subject);
      })
      .catch((fetchError) => {
        if (controller.signal.aborted) return;
        const error = commitTabErrorFrom(fetchError, sha);
        if (!error.notFound) log.warn(`Commit details failed to load: ${String(fetchError)}`);
        setError(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [sha, tabId, workspaceId]);

  const openFileDiff = (file: CommitFileChange): void => {
    const leftRef = detail?.parents[0] ?? EMPTY_TREE_SHA;
    openDiffTab(workspaceId, file.path, leftRef, sha, file.oldPath);
  };

  return (
    <CommitView
      sha={detail?.sha ?? sha}
      message={
        loading
          ? { text: t("editor.loading_commit") }
          : error && {
              text: error.message,
              ...(error.notFound && { onClose: () => closeTab(workspaceId, tabId) }),
            }
      }
      detail={detail && { ...detail, email: detail.authorEmail, at: detail.committerTs }}
      renderFile={(file) => <CommitFileButton file={file} onClick={() => openFileDiff(file)} />}
    />
  );
}

export function commitTabErrorFrom(error: unknown, sha: string): CommitTabError {
  const notFound = isCommitNotFoundError(error);
  return {
    notFound,
    message: notFound
      ? i18next.t("editor.commit_not_found", { sha: sha.slice(0, 7) })
      : i18next.t("editor.commit_load_failed"),
  };
}

function isCommitNotFoundError(error: unknown): boolean {
  const kind = gitErrorKind(error);
  return kind === "ref-not-found" || kind === "missing" || kind === "no-such-ref";
}

function gitErrorKind(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { kind?: unknown }).kind;
    return typeof kind === "string" ? kind : null;
  }
  return null;
}
