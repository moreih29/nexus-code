import type { TFunction } from "i18next";
import { useCallback, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { shownPath } from "../../../shared/fs/relative-path";
import type { IpcResult } from "../../../shared/ipc/result";
import { useNow } from "../../hooks/use-now";
import { ipcCallResult, ipcSettled } from "../../ipc/client";
import { configCommandOf } from "../../services/chat/claude/config";
import { CODEX_COMMANDS, codexStatusMarkdown } from "../../services/chat/codex/commands";
import { emptyCodexModel } from "../../services/chat/codex/model";
import type { PeerSendState } from "../../services/chat/composer-submit";
import type { PermissionAnswer } from "../../services/chat/controller/support";
import { shownFailure } from "../../services/chat/failure-text";
import type { ChatModel, PermissionRequest } from "../../services/chat/model";
import type { CommandCard } from "../../services/chat/store";
import type { WatchedChat } from "../../services/remote/peer-chat";
import { usePeerComposer } from "../../services/remote/peer-composer";
import { putPeerDraft, usePeerComposition } from "../../services/remote/peer-drafts";
import { peerWorkspaceId } from "../../services/remote/peer-workspace";
import {
  TERMINAL_PROFILE_SCHEMA,
  usePeerReadsChats,
  usePeerSpeaks,
  usePeerTypes,
} from "../../services/remote/room";
import { openRemoteSession, type RemoteTarget } from "../../state/stores/remote-view";
import { useChatLinks } from "../chat/chat-links";
import { ChatRequestDock } from "../chat/chat-shell";
import { CommandCardView } from "../chat/command-card";
import { Composer } from "../chat/composer";
import { composerHint, composerKeys } from "../chat/composer-chips";
import { LimitResumeView, showsLimitResume } from "../chat/limit-resume-banner";
import { RateLimitBanner } from "../chat/rate-limit-banner";
import type { InstructionsChipSlot } from "../chat/session-instructions-chip";
import type { RemotePanelPart } from "../chat/session-side-panel";
import { TurnFailureBanner } from "../chat/turn-failure-banner";
import { UsageLineView } from "../chat/usage-line";
import { showToast } from "../ui/toast";
import { remoteAnswerOf } from "./remote-answer";
import { RemoteCodexConfigDialog, RemoteConfigDialog } from "./remote-config-dialog";
import { RemoteInstructionsChip } from "./remote-instructions-chip";
import { RemoteSessionList } from "./remote-past-sessions";
import { RemoteProfileChip } from "./remote-profile-chip";
import { runInPeerTerminal } from "./remote-run-in-terminal";
import { closePeerSession } from "./remote-session-actions";
import { RemoteSessionHostContext } from "./remote-session-host";
import { remotePanelPartOf } from "./remote-side-panel";
import { rateLimitOf, usageLineOf } from "./remote-usage";

export function changesCard(
  changed: NonNullable<WatchedChat["panel"]>["changedFiles"],
  folder: string,
  t: TFunction,
  openChange: (path: string) => void,
): Pick<CommandCard, "sections"> {
  return {
    sections: [
      {
        title: t("chat.panel.changed.title"),
        empty: t("agentView.remote.noChanges"),
        rows: changed.map((file) => ({
          id: file.path,
          label: shownPath(file.path, folder),
          detail: file.created
            ? t("chat.panel.results.created")
            : `+${file.added ?? 0} −${file.removed ?? 0}`,
          actions: [{ label: t("chat.commands.open"), run: () => openChange(file.path) }],
        })),
      },
    ],
  };
}

export function RemoteControls({
  target,
  model,
  page,
  visible,
  peerSend,
  toMain,
  onShowMain,
  goalBar,
  consentCards,
  twinBanner,
  onPanelPart,
  selfId,
}: {
  target: RemoteTarget;
  selfId?: string;
  model: ChatModel;
  page: WatchedChat;
  visible: boolean;
  peerSend: PeerSendState;
  toMain: boolean;
  onShowMain: () => void;
  goalBar?: React.ReactNode;
  consentCards: React.ReactNode;
  twinBanner?: React.ReactNode;
  onPanelPart?: (part: RemotePanelPart) => void;
}) {
  const { t } = useTranslation();
  const host = useContext(RemoteSessionHostContext);
  const open = host?.openSession ?? openRemoteSession;
  const links = useChatLinks();
  const agent = target.kind === "codex" ? "codex" : "claude";
  const { deviceId, workspaceId, tabId } = target;
  const peerTakesPlanMode = usePeerSpeaks(deviceId, "0.13.0");
  const planModeOptions = agent === "claude" && peerTakesPlanMode;
  const folder = target.cwd ?? target.path;
  const types = usePeerTypes(deviceId);
  const readsChats = usePeerReadsChats(deviceId);
  const { deviceName, profile, workspaceName } = target;
  const instructions = useCallback(
    (slot: InstructionsChipSlot) => (
      <RemoteInstructionsChip
        chat={{ deviceId, workspaceId, tabId }}
        deviceName={deviceName}
        {...(profile ? { profile } : {})}
        workspaceName={workspaceName}
        controls
        {...slot}
      />
    ),
    [deviceId, workspaceId, tabId, deviceName, profile, workspaceName],
  );
  const inProfile = usePeerSpeaks(deviceId, TERMINAL_PROFILE_SCHEMA);
  const configurable = page.panel?.can?.config === true;
  const paneCommands = useMemo(
    () =>
      agent === "codex"
        ? CODEX_COMMANDS.filter(
            (c) =>
              ["resume", "context", "usage"].includes(c.name) ||
              (c.name === "config" && configurable),
          )
        : [],
    [agent, configurable],
  );
  const onError = useCallback(
    (message: string) =>
      showToast({
        kind: "error",
        message: t("agentView.remote.failed", { message: shownFailure(message) }),
      }),
    [t],
  );
  const composition = usePeerComposition({ deviceId, workspaceId, tabId });
  const composer = usePeerComposer({
    ref: { deviceId, workspaceId, tabId },
    agent: target.kind === "codex" ? "codex" : "claude",
    model,
    panel: page.panel,
    submissionContext: () => ({ selfId, baseline: page.total, showMain: onShowMain }),
    active: visible,
    filesRefused: t("agentView.remote.filesRefused"),
    onError,
    folders: { root: target.path, cwd: target.cwd ?? target.path },
    here: {
      items: () => model.items,
      showChanges: () => {
        const changed = page.panel?.changedFiles ?? [];
        if (changed.length === 0) {
          showToast({ kind: "info", message: t("agentView.remote.noChanges") });
          return undefined;
        }
        if (agent === "codex")
          return changesCard(changed, folder, t, (path) => links?.openChange(path));
        onPanelPart?.("changes");
        return undefined;
      },
      status: () =>
        codexStatusMarkdown(
          {
            ...emptyCodexModel(),
            ...model,
            ...(page.status.signedOut ? { account: null } : {}),
          },
          folder,
          t,
        ),
      openUrl: (url) => links?.openUrl(url),
      exit: host?.hideSession ?? (() => void closePeerSession(target)),
      ...(types && inProfile
        ? {
            terminal: {
              run: (line: string) => runInPeerTerminal(target, line, open),
              ...(page.status.phase
                ? {
                    restart: () =>
                      void ipcSettled(
                        ipcCallResult("remote", "peerChatRestart", {
                          deviceId,
                          workspaceId,
                          tabId,
                        }),
                      ).then((result) => {
                        if (!result.ok) onError(result.message);
                      }),
                  }
                : {}),
            },
          }
        : {}),
    },
    paneCommands,
    onOpened: (opened, draft) => {
      if (draft) putPeerDraft({ deviceId, workspaceId, tabId: opened }, draft);
      open({ ...target, tabId: opened, state: "idle", status: "idle" });
    },
  });
  const control = async (sent: Promise<IpcResult<unknown>>) => {
    const result = await ipcSettled(sent);
    if (!result.ok) onError(result.message);
  };
  const answer = (request: PermissionRequest, given: PermissionAnswer) =>
    void control(
      ipcCallResult("remote", "peerChatAnswer", {
        deviceId,
        workspaceId,
        tabId,
        requestId: request.requestId,
        ...remoteAnswerOf(given, request, planModeOptions),
      }),
    );
  const [resumeQuery, setResumeQuery] = useState<string | null>(null);
  const [config, setConfig] = useState<{ focus?: string } | null>(null);
  const onCommand = (text: string): boolean => {
    const opened =
      page.panel?.can?.config !== true
        ? null
        : agent === "claude"
          ? configCommandOf(text)
          : /^\/(config|settings)$/i.test(text.trim())
            ? {}
            : null;
    if (opened) {
      setConfig(opened);
      return true;
    }
    const part = remotePanelPartOf(text);
    if (
      part &&
      onPanelPart &&
      (agent === "claude" || (part !== "status" && part !== "mcp") || page.panel?.can?.mcpStatus)
    ) {
      onPanelPart(part);
      return true;
    }
    const resume = /^\/resume(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (resume) {
      if (model.running) showToast({ kind: "warning", message: t("chat.commands.resume_busy") });
      else setResumeQuery(resume[1]?.trim() ?? "");
      return true;
    }
    return composer.onCommand(text);
  };
  const now = useNow(visible, 60_000);
  const line = useMemo(() => usageLineOf(page.panel, now), [page.panel, now]);
  const bannerScope = ["remote-chat", deviceId, workspaceId, tabId, page.panel?.session?.id];
  const limit = useMemo(() => rateLimitOf(page.panel, now), [page.panel, now]);
  const chat =
    target.kind === "codex"
      ? { ...target, kind: "codex" as const }
      : { ...target, kind: "claude" as const };
  return (
    <>
      <ChatRequestDock
        model={model}
        goal={goalBar}
        extra={consentCards}
        card={{
          workspaceId: peerWorkspaceId(deviceId, workspaceId),
          cwd: target.cwd ?? target.path,
          rootPath: target.path,
          planModeOptions,
          onAnswer: answer,
        }}
        {...(toMain ? { onToMain: onShowMain } : {})}
      />
      <LimitResumeView scope={bannerScope} record={page.panel?.limitResume} />
      {!showsLimitResume(page.panel?.limitResume) && (
        <RateLimitBanner scope={bannerScope} limit={limit} />
      )}
      <TurnFailureBanner
        scope={bannerScope}
        model={model}
        onRetry={(text) =>
          composer.controller.send(text).catch((error: Error) => {
            onError(error.message);
          })
        }
      />
      {twinBanner}
      <Composer
        key={composer.controller.key}
        controller={composer.controller}
        composition={composition}
        peerSend={peerSend}
        takesDraft={false}
        state={composer.state}
        local={false}
        appCommands={false}
        {...(readsChats ? { instructions } : {})}
        commands={composer.commands}
        onCommand={onCommand}
        placeholder={
          toMain
            ? t("chat.strip.input_to_main")
            : model.running
              ? composerHint(t, true, target.kind === "codex" ? "codex" : "claude")
              : t("agentView.remote.placeholder", {
                  device: target.deviceName,
                  ...composerKeys(),
                  ...(target.kind === "codex" ? { context: "codex" } : {}),
                })
        }
        above={
          resumeQuery !== null ? (
            <RemoteSessionList
              target={target}
              query={resumeQuery}
              onClose={() => setResumeQuery(null)}
              {...(model.sessionId ? { exceptSessionId: model.sessionId } : {})}
            />
          ) : (
            composer.card && (
              <CommandCardView
                card={composer.card}
                workspaceId={peerWorkspaceId(deviceId, workspaceId)}
                cwd={target.cwd ?? target.path}
                rootPath={target.path}
                onClose={composer.closeCard}
              />
            )
          )
        }
        below={
          <UsageLineView
            line={line}
            trailing={(compact) => (
              <RemoteProfileChip
                target={chat}
                busy={model.running || model.permissions.length > 0}
                moveNow={page.panel?.can?.moveNow === true}
                conversation={model.items.length > 0}
                controls
                compact={compact}
              />
            )}
          />
        }
      />
      {agent === "claude" ? (
        <RemoteConfigDialog
          chat={{ deviceId, workspaceId, tabId }}
          running={model.running}
          open={config !== null}
          focus={config?.focus}
          onClose={() => setConfig(null)}
        />
      ) : (
        <RemoteCodexConfigDialog
          chat={{ deviceId, workspaceId, tabId }}
          open={config !== null}
          onClose={() => setConfig(null)}
        />
      )}
    </>
  );
}
