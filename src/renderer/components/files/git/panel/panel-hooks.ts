import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { validateGitRemoteUrl } from "../../../../../shared/git/remote-validation";
import { bannerEventId, useBannerDismissal } from "../../../../hooks/use-banner-dismissal";
import { gitErrorPlacement } from "../../../../services/error-surface/git-error-placement";
import { type useGitSession, useGitStore } from "../../../../state/stores/git";
import { usePanelViewOptionsStore } from "../../../../state/stores/panel-view-options";
import type { FormDialogField } from "../../../ui/form-dialog";
import { createCommitPickerSource } from "../commit/picker-source";
import { createBranchTargetPickerSource } from "../pickers/branch-target-picker-source";
import type { GitPanelPickersState } from "../pickers/use-panel-pickers";
import { buildPushGuardBannerView } from "../utils/push-guard-banner";
import type { GitDialogHostCallbacks } from "./dialog-host";
import { buildErrorAction } from "./panel-actions";
import type { GitDialogsState } from "./use-dialogs";
import type { GitPanelActions } from "./use-panel-actions";

type GitStore = ReturnType<typeof useGitStore.getState>;
type GitSession = ReturnType<typeof useGitSession>;

export function useGitDialogCallbacks({
  workspaceId,
  currentBranchName,
  ops,
  pickers,
  setMergeOptionsRequest,
  actions,
  inFlightKind,
}: {
  workspaceId: string;
  currentBranchName: string | null;
  ops: Pick<
    GitStore,
    | "listBranches"
    | "rebase"
    | "listRecentCommits"
    | "cherryPick"
    | "discard"
    | "removeRemote"
    | "push"
    | "commitEmpty"
    | "stashGroup"
    | "addRemote"
  >;
  pickers: GitPanelPickersState;
  setMergeOptionsRequest: GitDialogsState["setMergeOptionsRequest"];
  actions: Pick<
    GitPanelActions,
    | "openBranchCreateDialog"
    | "closeBranchCreateDialog"
    | "onCreateBranch"
    | "confirmMergeOption"
    | "revealTagInHistory"
  >;
  inFlightKind: string | undefined;
}): GitDialogHostCallbacks {
  const { t } = useTranslation("files");
  const { commitPickerRef, setCommitPickerRef, setCommitPickerOpen, setCommitBranchPickerOpen } =
    pickers;
  const mergeTargetSource = useMemo(
    () =>
      createBranchTargetPickerSource("merge", {
        workspaceId,
        currentBranch: currentBranchName,
        listBranches: ops.listBranches,
        acceptTarget: (targetRef) => {
          setMergeOptionsRequest({ targetRef });
        },
      }),
    [currentBranchName, ops.listBranches, setMergeOptionsRequest, workspaceId],
  );
  const rebaseTargetSource = useMemo(
    () =>
      createBranchTargetPickerSource("rebase", {
        workspaceId,
        currentBranch: currentBranchName,
        listBranches: ops.listBranches,
        acceptTarget: (targetRef) => {
          void ops.rebase(workspaceId, targetRef);
        },
      }),
    [currentBranchName, ops.listBranches, ops.rebase, workspaceId],
  );
  const commitPickerSource = useMemo(
    () =>
      createCommitPickerSource({
        workspaceId,
        currentBranch: currentBranchName,
        ref: commitPickerRef,
        listRecentCommits: ops.listRecentCommits,
        acceptCommit: (sha) => {
          void ops.cherryPick(workspaceId, sha);
        },
        requestBranch: () => {
          setCommitBranchPickerOpen(true);
        },
      }),
    [
      ops.cherryPick,
      commitPickerRef,
      currentBranchName,
      ops.listRecentCommits,
      workspaceId,
      setCommitBranchPickerOpen,
    ],
  );
  const commitBranchSource = useMemo(
    () =>
      createBranchTargetPickerSource("merge", {
        workspaceId,
        currentBranch: currentBranchName,
        title: t("git.commitPicker.pickFromBranch"),
        placeholder: t("git.commitPicker.pickFromBranchPlaceholder"),
        listBranches: ops.listBranches,
        acceptTarget: (targetRef) => {
          setCommitPickerRef(targetRef);
          setCommitPickerOpen(true);
        },
      }),
    [currentBranchName, ops.listBranches, workspaceId, setCommitPickerRef, setCommitPickerOpen, t],
  );
  const addRemoteFields = useMemo<FormDialogField[]>(
    () => [
      { name: "name", label: t("git.moreMenu.remote.label"), placeholder: "origin" },
      {
        name: "url",
        label: "URL",
        placeholder: "https://github.com/org/repo.git",
        validate: validateGitRemoteUrl,
      },
    ],
    [t],
  );
  return {
    workspaceId,
    onDiscard: (relPaths, source) => {
      void ops.discard(workspaceId, relPaths, source);
    },
    onRemoveRemote: (remote) => {
      void ops.removeRemote(workspaceId, remote);
    },
    onForcePush: (options) => {
      void ops.push(workspaceId, options);
    },
    onOpenBranchCreateDialog: actions.openBranchCreateDialog,
    onCloseBranchCreateDialog: actions.closeBranchCreateDialog,
    onCreateBranch: actions.onCreateBranch,
    onConfirmMergeOption: (mode) => {
      void actions.confirmMergeOption(mode);
    },
    onConfirmPublish: () => {
      void ops.push(workspaceId, { publish: true });
    },
    onConfirmEmptyCommit: (value) => {
      void ops.commitEmpty(workspaceId, value);
    },
    onConfirmStashGroup: (paths, message) => {
      void ops.stashGroup(workspaceId, paths, message);
    },
    onConfirmAddRemote: (name, url) => {
      void ops.addRemote(workspaceId, name, url);
    },
    onRevealTagInHistory: actions.revealTagInHistory,
    mergeTargetSource,
    rebaseTargetSource,
    commitPickerSource,
    commitBranchSource,
    addRemoteFields,
    branchCreateBusy: inFlightKind === "createBranch",
    mergeBusy: inFlightKind === "merge",
    publishBusy: inFlightKind === "push",
    emptyCommitBusy: inFlightKind === "commit",
    stashGroupBusy: inFlightKind === "stashGroup",
    addRemoteBusy: inFlightKind === "addRemote",
  };
}

export function useGitPanelNotices({
  workspaceId,
  session,
  repoPath,
  workspaceRootPath,
  contextBanner,
  activeOperation,
  refresh,
}: {
  workspaceId: string;
  session: GitSession;
  repoPath: string | undefined;
  workspaceRootPath: string | undefined;
  contextBanner: GitDialogsState["contextBanner"];
  activeOperation: unknown;
  refresh: GitStore["refresh"];
}) {
  const errorAction = buildErrorAction(session?.lastError, {
    workspaceId,
    cwd: repoPath ?? workspaceRootPath,
    onRetry: () => {
      void refresh(workspaceId);
    },
  });
  const panelError =
    session?.lastError &&
    gitErrorPlacement(session.lastError) !== "toast" &&
    !(session.repoInfo.kind === "git-missing" && session.lastError.kind === "git-missing")
      ? session.lastError
      : null;
  const pushGuardBanner = buildPushGuardBannerView({
    error: session?.lastError,
    pendingNonFFRetry: session?.pendingNonFFRetry,
    inFlightKind: session?.inFlightOp?.kind ?? null,
  });

  const gitNoticeScope = ["git", workspaceId, repoPath];
  const pushNotice = useBannerDismissal(
    [...gitNoticeScope, "push-guard"],
    pushGuardBanner
      ? [bannerEventId(session?.lastError), session?.pendingNonFFRetry?.attemptedAt]
      : undefined,
  );
  const errorNotice = useBannerDismissal(
    [...gitNoticeScope, "error"],
    panelError ? [bannerEventId(panelError)] : undefined,
  );
  const autofetchNotice = useBannerDismissal(
    [...gitNoticeScope, "autofetch-paused"],
    session?.autofetchPausedBannerVisible ? [session.autofetchLastError?.message] : undefined,
    true,
  );
  const contextNotice = useBannerDismissal(
    [...gitNoticeScope, "context"],
    contextBanner ? [bannerEventId(contextBanner)] : undefined,
  );
  const operationNotice = useBannerDismissal(
    [...gitNoticeScope, "operation"],
    activeOperation
      ? [JSON.stringify(activeOperation), bannerEventId(session?.lastError)]
      : undefined,
    true,
  );
  return {
    errorAction,
    panelError,
    pushGuardBanner,
    pushNotice,
    errorNotice,
    autofetchNotice,
    contextNotice,
    operationNotice,
  };
}

export function useGitPanelOps() {
  const directOps = useGitStore(
    useShallow((s) => ({
      refresh: s.refresh,
      init: s.init,
      stage: s.stage,
      unstage: s.unstage,
      discard: s.discard,
      commit: s.commit,
      commitEmpty: s.commitEmpty,
      undoLastCommit: s.undoLastCommit,
      fetchAll: s.fetchAll,
      pull: s.pull,
      push: s.push,
      pushTags: s.pushTags,
      stash: s.stash,
      stashPop: s.stashPop,
      stashGroup: s.stashGroup,
      rebase: s.rebase,
      cherryPick: s.cherryPick,
      continueOp: s.continueOp,
      abortOp: s.abortOp,
      markResolved: s.markResolved,
      listBranches: s.listBranches,
      listRecentCommits: s.listRecentCommits,
      addRemote: s.addRemote,
      removeRemote: s.removeRemote,
      createBranch: s.createBranch,
    })),
  );

  const panelUiOps = useGitStore(
    useShallow((s) => ({
      setCommitDraft: s.setCommitDraft,
      flushCommitDraft: s.flushCommitDraft,
      setCommitOption: s.setCommitOption,
      setAutofetchInterval: s.setAutofetchInterval,
      resumeAutofetch: s.resumeAutofetch,
      setPanelSegment: s.setPanelSegment,
      setHistoryRef: s.setHistoryRef,
      setExpandedGroup: s.setExpandedGroup,
      toggleExpandedTreeNode: s.toggleExpandedTreeNode,
      expandAllTrees: s.expandAllTrees,
      collapseAllTrees: s.collapseAllTrees,
    })),
  );

  const viewOptActions = usePanelViewOptionsStore(
    useShallow((s) => ({
      setViewMode: s.setViewMode,
      loadViewOptions: s.loadViewOptions,
    })),
  );
  return { directOps, panelUiOps, viewOptActions };
}
