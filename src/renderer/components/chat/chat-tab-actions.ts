import { createElement, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { shownFailure } from "../../services/chat/failure-text";
import type { AssistantItem, UserItem } from "../../services/chat/model";
import { type ComposerDraft, chatKey, useChatStore } from "../../services/chat/store";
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
      .catch((err: Error) => showToast({ kind: "error", message: shownFailure(err.message) }));
  };
  const continueInProfile = (profileId: string) => {
    reset();
    return controller.continueInProfile(profileId).then(
      () => true,
      (err: Error) => {
        showToast({ kind: "error", message: shownFailure(err.message) });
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

export function draftAgain(
  workspaceId: string,
  tabId: string,
  item: UserItem | AssistantItem,
): void {
  if (item.kind !== "user") return;
  const draft: ComposerDraft = { text: item.text, images: item.images, nonce: Date.now() };
  useChatStore.getState().update(chatKey(workspaceId, tabId), (prev) => ({ ...prev, draft }));
}
