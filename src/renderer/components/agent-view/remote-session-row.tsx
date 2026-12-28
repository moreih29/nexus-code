import { Monitor } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { RemoteSession, RemoteWorkspace } from "../../../../packages/remote-protocol/src/rpc";
import type { RoomPeer } from "../../../shared/remote/room";
import { useAnswered } from "../../services/agent-sessions/answered-asks";
import { remoteWorkspaceColor } from "../../services/agent-view/agents";
import { remoteSessionKey } from "../../services/agent-view/layout";
import type { RemoteResults } from "../../services/agent-view/remote-results";
import { GROUP_OF, remoteGroupOf } from "../../services/agent-view/remote-session-tree";
import { remoteDisplayName, remoteTitle } from "../../services/remote/display-name";
import { sessionGoalView } from "../../services/remote/goal";
import { peerServes } from "../../services/remote/room";
import { remoteSessionMessage } from "../../services/remote/session-message";
import { useAgentViewStore } from "../../state/stores/agent-view";
import {
  listedRemoteTarget,
  type OpenRemoteSession,
  openRemoteSession,
  type RemoteTarget,
} from "../../state/stores/remote-view";
import { cn } from "../../utils/cn";
import { AnswerButtons } from "../agent-list/row-answer";
import { AgentMark } from "../agent-list/row-line";
import { PlaceTag, type RowPlace, rowShellClass, SessionRowLines } from "../agent-list/session-row";
import { FailureLabel, LookGlyph, useDurationLabel, WaitSign } from "../agent-list/session-status";
import { GROUP_TINT, remoteStateLook } from "../agent-list/state-look";
import { TaskRowLine } from "../agent-list/task-row-line";
import { GoalLine } from "../chat/goal-bar";
import { PANEL_SHOWN_BG, PanelMark, type PanelPlace, panelPlaceOf } from "./panel-mark";
import { PeerProfileMark } from "./remote-profile-chip";
import { answerPeerSession } from "./remote-session-actions";
import type { RemoteRowTree } from "./remote-session-branch";
import {
  endSessionDrag,
  type SessionReorder,
  startSessionDrag,
  useSessionDrop,
} from "./session-drop";
import { SidebarDropIndicator } from "./sidebar-drop";

export function OpenRemoteSessionRow({
  session,
  peer,
  workspace,
  reorder,
  resultFeed,
  showContext,
  tree,
  compact,
  showProfile,
  onOpenSession,
  ...buttonProps
}: {
  compact?: boolean;
  session: RemoteSession;
  peer: RoomPeer;
  workspace?: RemoteWorkspace;
  reorder?: SessionReorder;
  resultFeed?: RemoteResults;
  showContext?: boolean;
  tree?: RemoteRowTree;
  showProfile?: boolean;
  onOpenSession?: OpenRemoteSession;
} & Omit<ComponentProps<"button">, "type" | "onClick" | "children" | "title">) {
  const where = useAgentViewStore((s) =>
    onOpenSession
      ? undefined
      : panelPlaceOf(s.root, remoteSessionKey({ deviceId: peer.id, ...session })),
  );
  const top = showContext && (tree === undefined || tree.depth === 0);
  const placed = top ? workspace : tree?.elsewhere;
  return (
    <RemoteSessionRow
      data-agent-row=""
      {...buttonProps}
      session={session}
      compact={compact}
      showProfile={showProfile}
      deviceId={peer.id}
      onReorder={reorder}
      where={where}
      device={top ? remoteDisplayName(peer.name) : undefined}
      place={
        placed
          ? remotePlace(placed)
          : top
            ? { kind: "workspace", name: remoteDisplayName(session.workspaceId) }
            : undefined
      }
      parent={tree?.parent}
      family={tree?.family}
      onAnswer={
        peerServes(peer, session.kind === "terminal" ? "terminal.control" : "chat.control")
          ? (requestId, allow) => answerPeerSession(peer.id, session, requestId, allow)
          : undefined
      }
      onOpen={() => {
        (onOpenSession ?? openRemoteSession)(listedRemoteTarget(peer, workspace, session));
        resultFeed?.markSeen([
          { deviceId: peer.id, session, hostReceipts: peerServes(peer, "sessions.markSeen") },
        ]);
      }}
    />
  );
}

export function remotePlace(workspace: RemoteWorkspace): RowPlace {
  return workspace.parentId !== undefined
    ? { kind: "branch", name: remoteDisplayName(workspace.git?.branch ?? workspace.name) }
    : {
        kind: "workspace",
        name: remoteDisplayName(workspace.name),
        color: remoteWorkspaceColor(workspace),
      };
}

export function RemoteSessionRow({
  session,
  where = null,
  deviceId,
  onReorder,
  onOpen,
  onAnswer,
  device,
  place,
  parent,
  family,
  compact,
  showProfile,
  className,
  ...rest
}: {
  session: RemoteSession;
  compact?: boolean;
  where?: PanelPlace | null;
  deviceId?: string;
  onReorder?: SessionReorder;
  onOpen?: () => void;
  onAnswer?: (requestId: string, allow: boolean) => Promise<void>;
  device?: string;
  place?: RowPlace;
  parent?: ReactNode;
  family?: ReactNode;
  showProfile?: boolean;
} & Omit<ComponentProps<"button">, "type" | "onClick" | "children" | "title">) {
  const { t, i18n } = useTranslation();
  const group = remoteGroupOf(session);
  const duration = useDurationLabel(session.since);
  const title = remoteTitle(session.title);
  const selected = where === "shown" || rest["aria-current"] === true;
  const state = t(remoteStateLook(session.state).labelKey);
  const message = remoteSessionMessage(session, i18n.language);
  const { waiting, goal } = session;
  const requestId = waiting?.kind === "permission" ? waiting.requestId : undefined;
  const answered = useAnswered(session, requestId);
  const dragRow = { key: session.tabId, deviceId, workspaceId: session.workspaceId };
  const { edge, dropProps } = useSessionDrop(dragRow, onReorder);
  const sign = session.failed ? (
    <FailureLabel />
  ) : session.state === "needs-you" ? (
    <WaitSign
      kind={session.waiting?.kind}
      label={session.waiting ? `${state} · ${t(`agentList.wait.${session.waiting.kind}`)}` : state}
      testId="remote-session-wait"
    />
  ) : (
    <span role="img" aria-label={state} title={state} className="inline-flex">
      <LookGlyph look={remoteStateLook(session.state)} />
    </span>
  );
  if (compact) {
    const lively = group === "attention" || group === "running" || group === "done";
    return (
      <TaskRowLine
        {...rest}
        mark={<AgentMark session={session} />}
        title={title}
        tooltip={message ? `${title}\n${message}` : title}
        emphasized={lively}
        tags={
          (place || parent) && (
            <>
              {place && <PlaceTag place={place} testId="remote-session-place" />}
              {parent}
            </>
          )
        }
        family={family}
        sign={sign}
        duration={duration}
        durationClass={
          group === "attention" || group === "done" ? GROUP_TINT[group] : "text-muted-foreground"
        }
        selected={selected}
        aria-current={selected || rest["aria-current"]}
        onSelect={() => onOpen?.()}
        testId="remote-session-task-row"
      />
    );
  }
  return (
    <div
      {...(onReorder && dropProps)}
      className={cn(
        rowShellClass({ attention: group === "attention", selected: selected && PANEL_SHOWN_BG }),
        className,
      )}
      data-testid="remote-session-item"
    >
      <SidebarDropIndicator edge={edge} testId="remote-session-drop" />
      {where && <PanelMark where={where} testId="remote-session-panel" />}
      <button
        type="button"
        {...rest}
        {...(onReorder && {
          draggable: true,
          onDragStart: (event) => startSessionDrag(event, dragRow),
          onDragEnd: endSessionDrag,
        })}
        onClick={onOpen}
        aria-current={selected || rest["aria-current"]}
        aria-label={title}
        className={cn(
          "absolute inset-0 rounded-(--radius-raised) outline-none focus-visible:ring-1 focus-visible:ring-ring",
          "data-[state=open]:bg-[var(--state-hover-bg)]",
        )}
        title={message ? `${title}\n${message}` : title}
        data-testid="remote-session-row"
      />
      <SessionRowLines
        icon={<AgentMark session={session} />}
        title={title}
        sign={
          <>
            {showProfile && session.kind !== "terminal" && (
              <PeerProfileMark profile={session.profile} nameClassName="@max-xs/agents:hidden" />
            )}
            {sign}
          </>
        }
        time={duration}
        timeHint={state}
        urgent={group === "attention" && !session.failed}
        device={device}
        place={place}
        parent={parent}
        preview={
          message && (
            <span
              className={cn(
                "min-w-0 truncate",
                session.failed
                  ? "text-(--state-error-fg)"
                  : session.waiting && "text-(--state-warning-fg)",
              )}
            >
              {message}
            </span>
          )
        }
        family={family}
      />
      {onAnswer && requestId !== undefined && !answered && (
        <AnswerButtons
          key={requestId}
          answer={(allow) => onAnswer(requestId, allow)}
          testId="remote-session-answer"
        />
      )}
      {goal && session.kind !== "terminal" && (
        <div className="pointer-events-none relative">
          <GoalLine
            tab={{
              goal: sessionGoalView(goal, session.kind),
              running: goal.running,
              startedAt: goal.startedAt,
            }}
          />
        </div>
      )}
    </div>
  );
}

export function DeviceChip({ name, className }: { name: string; className?: string }) {
  return (
    <span
      className={cn(
        "flex max-w-24 shrink-0 items-center gap-1 overflow-hidden rounded-full border border-border px-1.5 text-app-micro whitespace-nowrap text-muted-foreground",
        className,
      )}
    >
      <Monitor aria-hidden className="size-2.5 shrink-0" />
      <span className="truncate">{remoteDisplayName(name)}</span>
    </span>
  );
}

export function RemoteTabLabel({
  target,
  showDevice = true,
}: {
  target: RemoteTarget;
  showDevice?: boolean;
}) {
  return (
    <>
      {showDevice && <DeviceChip name={target.deviceName} />}
      <AgentMark session={target} className="size-3" />
      <span className="min-w-0 truncate">{remoteTitle(target.title)}</span>
      <RemoteStateGlyph target={target} />
    </>
  );
}

export function RemoteStateGlyph({ target }: { target: Pick<RemoteTarget, "kind" | "state"> }) {
  const { t } = useTranslation();
  const { state } = target;
  const group = state ? GROUP_OF[state] : "idle";
  const ended = target.kind === "terminal" && state === "ended";
  if (!state || (!ended && group === "idle")) return null;
  return (
    <span
      role="img"
      aria-label={t(remoteStateLook(state).labelKey)}
      className="inline-flex shrink-0"
    >
      <LookGlyph look={remoteStateLook(state)} />
    </span>
  );
}
