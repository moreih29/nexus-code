import { createElement, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { showToast } from "../ui/toast";
import { type InstructionsChipSlot, SessionInstructionsChip } from "./session-instructions-chip";

interface ProfileMoves {
  switchProfile(profileId: string): Promise<unknown>;
  continueInProfile(profileId: string): Promise<unknown>;
}

export function useProfileActions(controller: ProfileMoves, reset: () => void) {
  const { t } = useTranslation();
  const switchProfile = (profileId: string) => {
    reset();
    void controller
      .switchProfile(profileId)
      .catch((err: Error) => showToast({ kind: "error", message: err.message }));
  };
  const continueInProfile = (profileId: string) => {
    reset();
    return controller.continueInProfile(profileId).then(
      () => true,
      (err: Error) => {
        showToast({ kind: "error", message: err.message });
        return false;
      },
    );
  };
  const resumeFailed = (message: string) => {
    showToast({ kind: "error", message: t("chat.sessions.resume_failed", { message }) });
  };
  return { switchProfile, continueInProfile, resumeFailed };
}

export function useInstructionsChip(workspaceId: string, tabId: string) {
  return useCallback(
    (slot: InstructionsChipSlot) =>
      createElement(SessionInstructionsChip, { workspaceId, tabId, ...slot }),
    [workspaceId, tabId],
  );
}
