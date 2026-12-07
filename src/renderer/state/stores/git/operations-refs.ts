import { createLogger } from "../../../../shared/log/renderer";
import { ipcCallResult, unwrapGitResult } from "../../../ipc/client";
import type { OperationsSlice } from "./operations";
import type { GitStoreContext } from "./store-context";
import { isPendingNonFFError } from "./store-helpers";
import type { GitSession } from "./types";

const log = createLogger("git");

type AutofetchFields = Pick<
  GitSession,
  | "autofetchIntervalMin"
  | "autofetchManualPaused"
  | "autofetchPausedBannerVisible"
  | "autofetchLastError"
  | "autofetchConsecutiveFailures"
>;

function autofetchFieldsOf(session: GitSession): AutofetchFields {
  return {
    autofetchIntervalMin: session.autofetchIntervalMin,
    autofetchManualPaused: session.autofetchManualPaused,
    autofetchPausedBannerVisible: session.autofetchPausedBannerVisible,
    autofetchLastError: session.autofetchLastError,
    autofetchConsecutiveFailures: session.autofetchConsecutiveFailures,
  };
}

export type RefOperations = Pick<
  OperationsSlice,
  | "checkout"
  | "checkoutDetached"
  | "checkoutTracking"
  | "merge"
  | "rebase"
  | "cherryPick"
  | "abortOp"
  | "continueOp"
  | "markResolved"
  | "resetSoft"
  | "createBranch"
  | "deleteBranch"
  | "deleteRemoteBranch"
  | "renameBranch"
  | "setUpstream"
  | "fastForwardBranch"
  | "addRemote"
  | "removeRemote"
  | "createTag"
  | "deleteTag"
  | "deleteRemoteTag"
  | "setAutofetchInterval"
  | "pauseAutofetch"
  | "resumeAutofetch"
  | "clearPendingNonFFRetry"
>;

export function createRefOperations(ctx: GitStoreContext): RefOperations {
  const { updateExistingSession, upsertSession, runOperation, runOperationStrict } = ctx;

  async function applyAutofetch(
    workspaceId: string,
    change: Partial<AutofetchFields>,
    action: string,
    send: () => Promise<{ ok: true } | { ok: false; message: string }>,
  ): Promise<void> {
    let before: AutofetchFields | undefined;
    upsertSession(workspaceId, (session) => {
      before = autofetchFieldsOf(session);
      return { ...session, ...change };
    });
    const result = await send().catch((error: unknown) => ({
      ok: false as const,
      message: error instanceof Error ? error.message : String(error),
    }));
    if (result.ok) return;
    log.error(`autofetch ${action} failed: ${result.message}`);
    const restored = before;
    if (restored) updateExistingSession(workspaceId, (session) => ({ ...session, ...restored }));
  }

  return {
    async checkout(workspaceId, ref) {
      await runOperation(workspaceId, "checkout", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "checkout", { workspaceId, ref }, { signal })),
      );
    },

    async checkoutDetached(workspaceId, sha) {
      await runOperation(workspaceId, "checkoutDetached", async (signal) =>
        unwrapGitResult(
          await ipcCallResult("git", "checkoutDetached", { workspaceId, sha }, { signal }),
        ),
      );
    },

    async checkoutTracking(workspaceId, remoteRef) {
      await runOperation(workspaceId, "checkoutTracking", async (signal) =>
        unwrapGitResult(
          await ipcCallResult("git", "checkoutTracking", { workspaceId, remoteRef }, { signal }),
        ),
      );
    },

    async merge(workspaceId, branch, mode = "default") {
      return runOperation(workspaceId, "merge", async (signal) =>
        unwrapGitResult(
          await ipcCallResult("git", "merge", { workspaceId, branch, mode }, { signal }),
        ),
      );
    },

    async rebase(workspaceId, onto) {
      return runOperation(workspaceId, "rebase", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "rebase", { workspaceId, onto }, { signal })),
      );
    },

    async cherryPick(workspaceId, sha) {
      const result = await runOperation(workspaceId, "cherryPick", async (signal) => {
        unwrapGitResult(await ipcCallResult("git", "cherryPick", { workspaceId, sha }, { signal }));
        return true;
      });
      return result === true;
    },

    async abortOp(workspaceId) {
      await runOperation(workspaceId, "abortOp", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "abortOp", { workspaceId }, { signal })),
      );
    },

    async continueOp(workspaceId) {
      return runOperation(workspaceId, "continueOp", async (signal) =>
        unwrapGitResult(await ipcCallResult("git", "continueOp", { workspaceId }, { signal })),
      );
    },

    async markResolved(workspaceId, paths) {
      if (paths.length === 0) return undefined;
      return runOperation(workspaceId, "markResolved", async (signal) =>
        unwrapGitResult(
          await ipcCallResult("git", "markResolved", { workspaceId, paths }, { signal }),
        ),
      );
    },

    async resetSoft(workspaceId, targetSha) {
      const result = await runOperation(workspaceId, "resetSoft", async (signal) => {
        unwrapGitResult(
          await ipcCallResult("git", "resetSoft", { workspaceId, targetSha }, { signal }),
        );
        return true;
      });
      return result === true;
    },

    async createBranch(workspaceId, name, checkoutOrOptions) {
      const options =
        typeof checkoutOrOptions === "boolean"
          ? { checkout: checkoutOrOptions }
          : (checkoutOrOptions ?? {});
      await runOperation(workspaceId, "createBranch", async (signal) =>
        unwrapGitResult(
          await ipcCallResult(
            "git",
            "createBranch",
            { workspaceId, name, checkout: options.checkout, fromRef: options.fromRef },
            { signal },
          ),
        ),
      );
    },

    async deleteBranch(workspaceId, name, force) {
      await runOperationStrict(workspaceId, "deleteBranch", async (signal) =>
        unwrapGitResult(
          await ipcCallResult("git", "deleteBranch", { workspaceId, name, force }, { signal }),
        ),
      );
    },

    async deleteRemoteBranch(workspaceId, remote, name) {
      await runOperationStrict(workspaceId, "deleteRemoteBranch", async (signal) =>
        unwrapGitResult(
          await ipcCallResult(
            "git",
            "deleteRemoteBranch",
            { workspaceId, remote, name },
            { signal },
          ),
        ),
      );
    },

    async renameBranch(workspaceId, from, to) {
      await runOperationStrict(workspaceId, "renameBranch", async (signal) =>
        unwrapGitResult(
          await ipcCallResult("git", "renameBranch", { workspaceId, from, to }, { signal }),
        ),
      );
    },

    async setUpstream(workspaceId, branch, upstream) {
      await runOperationStrict(workspaceId, "setUpstream", async (signal) =>
        unwrapGitResult(
          await ipcCallResult("git", "setUpstream", { workspaceId, branch, upstream }, { signal }),
        ),
      );
    },

    async fastForwardBranch(workspaceId, branch, remote, remoteRef) {
      return runOperation(workspaceId, "fastForwardBranch", async (signal) =>
        unwrapGitResult(
          await ipcCallResult(
            "git",
            "fastForwardBranch",
            { workspaceId, branch, remote, remoteRef },
            { signal },
          ),
        ),
      );
    },

    async addRemote(workspaceId, name, url) {
      const result = await runOperation(workspaceId, "addRemote", async (signal) => {
        unwrapGitResult(
          await ipcCallResult("git", "addRemote", { workspaceId, name, url }, { signal }),
        );
        return true;
      });
      return result === true;
    },

    async removeRemote(workspaceId, name) {
      const result = await runOperation(workspaceId, "removeRemote", async (signal) => {
        unwrapGitResult(
          await ipcCallResult("git", "removeRemote", { workspaceId, name }, { signal }),
        );
        return true;
      });
      return result === true;
    },

    async createTag(workspaceId, name, options = {}) {
      const result = await runOperation(workspaceId, "createTag", async (signal) => {
        unwrapGitResult(
          await ipcCallResult(
            "git",
            "createTag",
            { workspaceId, name, ref: options.ref, message: options.message },
            { signal },
          ),
        );
        return true;
      });
      return result === true;
    },

    async deleteTag(workspaceId, name) {
      const result = await runOperation(workspaceId, "deleteTag", async (signal) => {
        unwrapGitResult(await ipcCallResult("git", "deleteTag", { workspaceId, name }, { signal }));
        return true;
      });
      return result === true;
    },

    async deleteRemoteTag(workspaceId, remote, name) {
      const result = await runOperation(workspaceId, "deleteRemoteTag", async (signal) => {
        unwrapGitResult(
          await ipcCallResult("git", "deleteRemoteTag", { workspaceId, remote, name }, { signal }),
        );
        return true;
      });
      return result === true;
    },

    async setAutofetchInterval(workspaceId, autofetchIntervalMin) {
      await applyAutofetch(
        workspaceId,
        {
          autofetchIntervalMin,
          autofetchManualPaused: false,
          autofetchPausedBannerVisible: false,
          autofetchLastError: null,
          autofetchConsecutiveFailures: 0,
        },
        "setSchedule",
        () =>
          ipcCallResult("autofetch", "setSchedule", {
            workspaceId,
            intervalMin: autofetchIntervalMin,
          }),
      );
    },

    async pauseAutofetch(workspaceId) {
      await applyAutofetch(workspaceId, { autofetchManualPaused: true }, "pause", () =>
        ipcCallResult("autofetch", "pause", { workspaceId }),
      );
    },

    async resumeAutofetch(workspaceId) {
      await applyAutofetch(
        workspaceId,
        {
          autofetchManualPaused: false,
          autofetchPausedBannerVisible: false,
          autofetchLastError: null,
          autofetchConsecutiveFailures: 0,
        },
        "resume",
        () => ipcCallResult("autofetch", "resume", { workspaceId }),
      );
    },

    clearPendingNonFFRetry(workspaceId) {
      updateExistingSession(workspaceId, (cur) => ({
        ...cur,
        pendingNonFFRetry: null,
        lastError: isPendingNonFFError(cur.lastError) ? null : cur.lastError,
      }));
    },
  };
}
