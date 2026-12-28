import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RUN_ITEMS_SCHEMA } from "../../../../packages/remote-protocol/src";
import { useBannerDismissal } from "../../hooks/use-banner-dismissal";
import { ipcCallResult } from "../../ipc/client";
import { remoteSessionKey } from "../../services/agent-view/layout";
import { useRemotePaneSeen } from "../../services/agent-view/remote-results";
import { ChatFilesContext } from "../../services/chat/chat-files";
import type { PeerSendState } from "../../services/chat/composer-submit";
import { lookAreaOf } from "../../services/chat/look-area";
import type { AssistantItem, ChatModel, UserItem } from "../../services/chat/model";
import { agentTranscript } from "../../services/chat/panel";
import type { WatchedChat } from "../../services/remote/peer-chat";
import { usePeerChatAccess } from "../../services/remote/peer-chat-access";
import { peerChatFiles, peerImageLoader } from "../../services/remote/peer-chat-media";
import { restorePeerComposition } from "../../services/remote/peer-drafts";
import { peerRunRows, usePeerRuns } from "../../services/remote/peer-runs";
import {
  previewOf,
  recoverPeerSubmission,
  usePeerSubmissions,
} from "../../services/remote/peer-submissions";
import { taskOpener, usePeerAgentPrompt, usePeerWork } from "../../services/remote/peer-work";
import {
  peerWorkspaceId,
  setPeerRoot,
  usePeerChatFileChanges,
} from "../../services/remote/peer-workspace";
import {
  type PeerReach,
  TERMINAL_PROFILE_SCHEMA,
  usePeerSessions,
  usePeerSpeaks,
  usePeerTypes,
} from "../../services/remote/room";
import { useChatFontStyle } from "../../state/stores/chat-font";
import {
  openRemoteSession,
  type RemoteTarget,
  refreshRemoteTarget,
} from "../../state/stores/remote-view";
import { ImageLoaderContext } from "../chat/chat-image";
import { ChatLinksContext } from "../chat/chat-links";
import {
  ChatEmptyState,
  ChatShell,
  RequestDock,
  showsEmptyChat,
  useChatPanelPlace,
  useShownAgent,
} from "../chat/chat-shell";
import { ChatPhaseBanner, ChatSignedOutBanner } from "../chat/chat-state-banner";
import {
  type CallReveal,
  type MessageActions,
  MessageList,
  type OlderMessages,
  type ShownMove,
} from "../chat/message-list";
import { focusChatTab } from "../chat/permission-card";
import { QuickLook, type QuickLookList } from "../chat/quick-look";
import { RewindDialog } from "../chat/rewind-dialog";
import {
  type RemotePanelAsk,
  type RemotePanelPart,
  remoteAgentsOf,
} from "../chat/session-side-panel";
import { TerminalTwinBanner } from "../chat/terminal-twin-banner";
import { forkPeerChat, peerRewinder } from "./remote-chat-actions";
import { remotePanelCalls, told } from "./remote-chat-calls";
import { consentFromChat, usePeerConsents } from "./remote-consents";
import { RemoteControls } from "./remote-controls";
import { useRemoteGoalBar } from "./remote-goal-bar";
import { useRemoteLinks } from "./remote-links";
import { paneConsentCards } from "./remote-pane-consents";
import { Unreachable, ViewOnly } from "./remote-pane-notices";
import { RemoteSessionList } from "./remote-past-sessions";
import { RemotePrintRunPane } from "./remote-print-run-pane";
import { peerProfileName } from "./remote-profile-chip";
import { CODEX_SIGN_IN, runInPeerTerminal } from "./remote-run-in-terminal";
import { RemoteSessionHostContext } from "./remote-session-host";
import { panelSummaryCounts, RemoteSidePanel } from "./remote-side-panel";

const NO_CHANGES: readonly never[] = [];

export function RemoteChatView({
  target,
  page,
  model,
  older,
  visible,
  reach,
  peerSend,
  controls,
  selfId,
}: {
  target: RemoteTarget;
  page: WatchedChat;
  model: ChatModel;
  older?: OlderMessages;
  visible: boolean;
  reach: PeerReach;
  peerSend: PeerSendState;
  controls: boolean;
  selfId?: string;
}) {
  const { t } = useTranslation();
  const host = useContext(RemoteSessionHostContext);
  const open = host?.openSession ?? openRemoteSession;
  const { deviceId, workspaceId, tabId } = target;
  const listed = usePeerSessions([deviceId], visible && reach === "online")[deviceId];
  const list = listed?.status === "ready" ? listed.list : undefined;
  const session = list?.sessions.find((s) => s.workspaceId === workspaceId && s.tabId === tabId);
  useRemotePaneSeen(deviceId, session, visible && reach === "online");
  const consents = usePeerConsents(deviceId, host ? undefined : list?.consents).filter((consent) =>
    consentFromChat(consent, target),
  );
  const consentCards = paneConsentCards(consents, {
    controls,
    deviceId,
    workspaceId,
    tabId,
    device: target.deviceName,
    list,
  });
  const submissions = usePeerSubmissions({ deviceId, workspaceId, tabId });
  const previewItems = useMemo(() => {
    const visible = submissions.filter(
      (entry) => entry.status !== "sending" || !entry.provisionalEcho,
    );
    return visible.length ? [...model.items, ...visible.map(previewOf)] : model.items;
  }, [model.items, submissions]);
  const recover = (key: string) => {
    const ref = { deviceId, workspaceId, tabId };
    const submission = recoverPeerSubmission(ref, key.replace(/^pending:/, ""));
    if (submission) {
      restorePeerComposition(ref, submission);
      focusChatTab(rootRef.current);
    }
  };
  const fontStyle = useChatFontStyle();
  const claude = target.kind !== "codex";
  const sessionKey = remoteSessionKey(target);
  const focusKey = host?.focusKey ?? sessionKey;
  const shell = useChatPanelPlace(focusKey, visible);
  const { rootRef } = shell;
  const [panelAsk, setPanelAsk] = useState<RemotePanelAsk | null>(null);
  const askPanel = (part: RemotePanelPart, id?: string) =>
    setPanelAsk((prev) => ({ part, seq: (prev?.seq ?? 0) + 1, ...(id ? { id } : {}) }));
  // biome-ignore lint/correctness/useExhaustiveDependencies: each ask once, where the panel then is
  useEffect(() => {
    if (panelAsk) shell.openPanel();
  }, [panelAsk?.seq]);

  const { panel: full, rest } = usePeerWork({ deviceId, workspaceId, tabId }, page.panel);
  const runs = usePeerRuns({ deviceId, workspaceId, tabId }, visible && reach === "online");
  const runRows = useMemo(() => peerRunRows(runs), [runs]);
  const agents = useMemo(
    () => [...remoteAgentsOf(full, model), ...runRows],
    [full, model, runRows],
  );
  const { shown: picked, showAgent, onKeyDown } = useShownAgent(agents, shell);
  const shown = usePeerAgentPrompt({ deviceId, workspaceId, tabId }, picked, full);
  const taskShower = useRef<NonNullable<MessageActions["taskShower"]>>(() => undefined);
  taskShower.current = (item) => {
    const toolUseId =
      model.tasks[item.taskId]?.toolUseId ??
      item.toolUseId ??
      agents.find((a) => a.taskId === item.taskId)?.toolUseId;
    if (toolUseId && agents.some((a) => a.toolUseId === toolUseId)) {
      return () => showAgent(toolUseId);
    }
    if (!claude) return undefined;
    return taskOpener(full, rest, item, (id) => askPanel("jobs", id));
  };
  const [callAsk, setCallAsk] = useState<CallReveal | null>(null);
  const showCall = (toolUseId: string) => {
    showAgent(null);
    setCallAsk((prev) => ({ toolUseId, seq: (prev?.seq ?? 0) + 1 }));
  };
  const ref = { deviceId, workspaceId, tabId };
  const reachable = controls && reach === "online";
  const bannerScope = ["remote-chat", deviceId, workspaceId, tabId, full?.session?.id];
  const unreachableNotice = useBannerDismissal(
    [...bannerScope, "unreachable"],
    reach !== "online" ? [reach] : undefined,
    true,
  );
  const viewOnlyNotice = useBannerDismissal(
    [...bannerScope, "view-only"],
    controls ? undefined : [true],
    true,
  );
  const types = usePeerTypes(deviceId);
  const inProfile = usePeerSpeaks(deviceId, TERMINAL_PROFILE_SCHEMA);
  const hasCodexCommands = usePeerSpeaks(deviceId, "0.13.0");

  const running = model.running;
  const can = reachable ? full?.can : undefined;
  const [rewinding, setRewinding] = useState<UserItem | null>(null);
  const rewinder = useMemo(
    () => peerRewinder({ deviceId, workspaceId, tabId }),
    [deviceId, workspaceId, tabId],
  );
  const forkFrom = useRef<(itemKey?: string) => void>(() => undefined);
  forkFrom.current = (itemKey) => {
    const from = itemKey
      ? model.items.find((i) => i.kind === "user" && (i.uuid ?? i.key) === itemKey)
      : undefined;
    void forkPeerChat(target, itemKey, from?.kind === "user" ? from : undefined, open);
  };
  const canRewind = can?.rewind === true;
  const canFork = can?.fork === true;
  const canBackground = can?.background === true;
  const asking = model.permissions;
  const actions = useMemo<MessageActions>(
    () => ({
      running,
      canFork,
      ...(!claude
        ? {
            canForkItem: (item: UserItem | AssistantItem) => item.forkable === true,
            canRewindItem: (item: UserItem) => item.rewindable === true,
          }
        : {}),
      ...(canRewind ? { onRewind: (item: UserItem) => setRewinding(item) } : {}),
      ...(canFork
        ? { onFork: (item: UserItem | AssistantItem) => forkFrom.current(item.uuid ?? item.key) }
        : {}),
      ...(canBackground
        ? {
            onBackground: (toolUseId: string) =>
              told(
                ipcCallResult("remote", "peerChatBackground", {
                  deviceId,
                  workspaceId,
                  tabId,
                  toolUseId,
                }),
              ),
          }
        : {}),
      waiting: new Set(asking.flatMap((p) => (p.toolUseId ? [p.toolUseId] : []))),
      taskShower: (item) => taskShower.current(item),
    }),
    [running, canFork, canRewind, canBackground, claude, asking, deviceId, workspaceId, tabId],
  );

  const movedThere = full?.moves;
  const moves = useMemo<ShownMove[] | undefined>(
    () =>
      movedThere?.map((move) => ({
        profileId: `remote:${move.profile}`,
        after: move.after,
        at: move.at,
        label: peerProfileName(move.profile, t),
      })),
    [movedThere, t],
  );

  const mediaAccess = usePeerChatAccess(deviceId);
  const runId = shown?.run?.id;
  const readsRunItems = usePeerSpeaks(deviceId, RUN_ITEMS_SCHEMA);
  const loadRunImage = useMemo(
    () =>
      readsRunItems && runId !== undefined
        ? peerImageLoader({ deviceId, workspaceId, tabId, runId }, mediaAccess, visible)
        : null,
    [deviceId, workspaceId, tabId, runId, mediaAccess, visible, readsRunItems],
  );
  const loadImage = useMemo(
    () => peerImageLoader({ deviceId, workspaceId, tabId }, mediaAccess, visible),
    [deviceId, workspaceId, tabId, mediaAccess, visible],
  );
  const files = useMemo(
    () => peerChatFiles({ deviceId, workspaceId, tabId }, mediaAccess, visible),
    [deviceId, workspaceId, tabId, mediaAccess, visible],
  );
  const peerWorkspace = peerWorkspaceId(deviceId, workspaceId);
  useEffect(() => setPeerRoot(peerWorkspace, target.path), [peerWorkspace, target.path]);
  usePeerChatFileChanges(peerWorkspace, full?.changedFiles ?? NO_CHANGES, model.tools);
  const [look, setLook] = useState<(QuickLookList & { runId?: string }) | null>(null);
  const links = useRemoteLinks(target, { model }, files, setLook, host?.openFileBeside);
  useEffect(() => {
    setLook((current) =>
      visible && (current?.runId === undefined || current.runId === runId) ? current : null,
    );
  }, [visible, runId]);

  const { goalNow, goalBar } = useRemoteGoalBar({
    view: full?.goal,
    claude,
    sessionKey,
    model,
    reachable,
    deviceName: target.deviceName,
    chat: ref,
  });

  const signInThere = () => runInPeerTerminal(target, CODEX_SIGN_IN, open);
  const twin = full ? (full.twin?.tabId ?? null) : undefined;
  const twinSession = twin
    ? list?.sessions.find(
        (s) => s.workspaceId === workspaceId && s.tabId === twin && s.kind === "terminal",
      )
    : undefined;
  const showTwin = twinSession
    ? () => {
        const { profile: _theirs, cwd: _its, state: _was, ask: _asked, ...rest } = target;
        open(
          refreshRemoteTarget(
            { ...rest, kind: "terminal", tabId: twinSession.tabId, title: twinSession.title },
            list?.workspaces.find((workspace) => workspace.id === workspaceId),
            twinSession,
          ),
        );
      }
    : undefined;
  const twinBanner =
    claude && visible ? (
      <TerminalTwinBanner scope={[...bannerScope, "terminal-twin"]} twin={twin} onShow={showTwin} />
    ) : null;
  const panel = (className: string) => (
    <RemoteSidePanel
      target={target}
      branch={list?.workspaces.find(({ id }) => id === workspaceId)?.git?.branch}
      panel={full}
      rest={rest}
      model={model}
      runs={runRows}
      controls={reachable}
      onShowAgent={showAgent}
      onShowCall={showCall}
      {...remotePanelCalls(ref, {
        claude,
        codexCompacts:
          Boolean(hasCodexCommands || can?.mcpStatus) &&
          page.status.phase === "ready" &&
          !page.status.signedOut,
        refreshesMcp:
          Boolean(can?.mcpStatus) && page.status.phase === "ready" && model.process === "running",
        remoteControl: reachable && Boolean(full?.remoteControl),
      })}
      signedOut={page.status.signedOut}
      {...(canFork ? { onForkSession: () => forkFrom.current() } : {})}
      {...(actions.onBackground ? { onBackground: actions.onBackground } : {})}
      reveal={panelAsk}
      goal={goalNow}
      className={className}
    />
  );

  return (
    <ImageLoaderContext.Provider value={loadImage}>
      <ChatFilesContext.Provider value={files}>
        <ChatLinksContext.Provider value={links}>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: ⌘[ and ⌘] step through the agents from anywhere in the chat */}
          <div
            ref={rootRef}
            className="chat-font relative flex min-h-0 flex-1 flex-col bg-background"
            style={fontStyle}
            data-testid="remote-chat"
            data-chat-drop
            onKeyDown={onKeyDown}
          >
            <ChatPhaseBanner
              scope={bannerScope}
              status={page.status}
              {...(reachable && page.status.phase
                ? { onRestart: () => told(ipcCallResult("remote", "peerChatRestart", ref)) }
                : {})}
            />
            <ChatSignedOutBanner
              scope={bannerScope}
              status={page.status}
              {...(reachable && types && inProfile ? { onSignIn: signInThere } : {})}
              {...(reachable
                ? {
                    onCheck: () => told(ipcCallResult("remote", "peerChatCheckSignIn", ref)),
                  }
                : {})}
            />
            <ChatShell
              shell={shell}
              agents={agents}
              shown={shown}
              onShowAgent={showAgent}
              summaryCounts={() => panelSummaryCounts(full, agents)}
              panel={panel}
            >
              {shown?.run ? (
                <RemotePrintRunPane
                  key={shown.run.id}
                  target={target}
                  row={shown.run}
                  visible={visible}
                  controls={reachable}
                  loadImage={loadRunImage}
                  onLook={(list) => setLook({ ...list, runId })}
                />
              ) : (
                <MessageList
                  workspaceId={peerWorkspace}
                  cwd={target.cwd ?? target.path}
                  rootPath={target.path}
                  history={null}
                  model={
                    shown || previewItems === model.items
                      ? model
                      : { ...model, items: previewItems }
                  }
                  actions={shown ? undefined : { ...actions, onRecoverSubmission: recover }}
                  items={shown ? agentTranscript(model, shown) : undefined}
                  itemsDone={shown !== undefined && shown.status !== "running"}
                  reveal={shown ? null : callAsk}
                  {...(moves ? { moves } : {})}
                  {...(older && !shown ? { older } : {})}
                  empty={
                    !shown && showsEmptyChat(page.status.phase) ? (
                      <ChatEmptyState
                        agent={claude ? "claude" : "codex"}
                        cwd={target.cwd ?? target.path}
                      >
                        {reachable && <RemoteSessionList target={target} />}
                      </ChatEmptyState>
                    ) : undefined
                  }
                />
              )}
              {reach !== "online" ? (
                <Unreachable
                  reach={reach}
                  device={target.deviceName}
                  goalBar={goalBar}
                  notice={unreachableNotice}
                />
              ) : !controls ? (
                <>
                  {consentCards && <RequestDock>{consentCards}</RequestDock>}
                  <ViewOnly
                    model={model}
                    device={target.deviceName}
                    goalBar={goalBar}
                    notice={viewOnlyNotice}
                  />
                </>
              ) : (
                <RemoteControls
                  target={target}
                  model={model}
                  page={page}
                  visible={visible}
                  peerSend={peerSend}
                  toMain={shown !== undefined}
                  onShowMain={() => showAgent(null)}
                  goalBar={goalBar}
                  consentCards={consentCards}
                  twinBanner={twinBanner}
                  onPanelPart={askPanel}
                  selfId={selfId}
                />
              )}
            </ChatShell>
            {canRewind && (
              <RewindDialog
                controller={rewinder}
                conversationOnly={!claude}
                item={rewinding}
                cwd={target.cwd ?? target.path}
                onClose={() => setRewinding(null)}
              />
            )}
            {visible && look && (look.runId === undefined || look.runId === runId) && (
              <ImageLoaderContext.Provider
                value={look.runId === undefined ? loadImage : loadRunImage}
              >
                <QuickLook
                  workspaceId={peerWorkspace}
                  peerRoot={target.path}
                  list={look}
                  area={lookAreaOf(rootRef.current)}
                  local={false}
                  onIndex={(index) => setLook({ ...look, index })}
                  onClose={() => setLook(null)}
                  openBesideInWorkspace={host !== null}
                  onOpenBeside={(path, options) => {
                    if (!links.openBeside(path, options)) return false;
                    setLook(null);
                    return true;
                  }}
                />
              </ImageLoaderContext.Provider>
            )}
          </div>
        </ChatLinksContext.Provider>
      </ChatFilesContext.Provider>
    </ImageLoaderContext.Provider>
  );
}
