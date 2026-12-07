import i18next from "i18next";
import { Monitor, SquareTerminal } from "lucide-react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { RemoteSession, RemoteWorkspace } from "../../../../packages/remote-protocol/src/rpc";
import type { RoomPeer } from "../../../shared/remote/room";
import { remoteSessionKey } from "../../services/agent-view/layout";
import type { RemoteResults } from "../../services/agent-view/remote-results";
import { GROUP_OF, remoteGroupOf } from "../../services/agent-view/remote-session-tree";
import { resumeTimeText } from "../../services/chat/limit-resume";
import { remoteDisplayName, remoteTitle } from "../../services/remote/display-name";
import { peerServes } from "../../services/remote/room";
import { useAgentViewStore } from "../../state/stores/agent-view";
import {
  listedRemoteTarget,
  type OpenRemoteSession,
  openRemoteSession,
  type RemoteTarget,
} from "../../state/stores/remote-view";
import { cn } from "../../utils/cn";
import { PlaceTag, type RowPlace, rowShellClass, SessionRowLines } from "../agent-list/session-row";
import { FailureLabel, LookGlyph, useDurationLabel, WaitSign } from "../agent-list/session-status";
import { GROUP_TINT, remoteStateLook } from "../agent-list/state-look";
import { TaskRowLine } from "../agent-list/task-row-line";
import { ClaudeIcon, CodexIcon } from "../chat/agent-icons";
import {
  ContextMenuContent,
  ContextMenuItems,
  ContextMenuRoot,
  ContextMenuTrigger,
  type MenuItemSpec,
} from "../ui/context-menu";
import { useContextMenuHandoff } from "../ui/use-context-menu-handoff";
import { PANEL_SHOWN_BG, PanelMark, type PanelPlace, panelPlaceOf } from "./panel-mark";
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
    : { kind: "workspace", name: remoteDisplayName(workspace.name) };
}

export function SessionMenu({
  onRename,
  onClose,
  children,
}: {
  onRename: () => void;
  onClose: () => void;
  children: ReactElement;
}) {
  const handoff = useContextMenuHandoff();
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger>{children}</ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={handoff.onCloseAutoFocus}>
        <ContextMenuItems
          items={remoteSessionMenu({
            rename: () => handoff.defer(onRename),
            close: () => handoff.defer(onClose),
          })}
        />
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}

export function remoteSessionMenu(actions: { rename(): void; close(): void }): MenuItemSpec[] {
  return [
    { kind: "item", label: i18next.t("tabBar.rename_tab_menu"), onSelect: actions.rename },
    { kind: "separator" },
    { kind: "item", label: i18next.t("tabBar.close"), onSelect: actions.close },
  ];
}

const MARK_TINT: Partial<Record<RemoteSession["kind"], string>> = {
  terminal: "text-muted-foreground",
};

export function RemoteSessionRow({
  session,
  where = null,
  deviceId,
  onReorder,
  onOpen,
  device,
  place,
  parent,
  family,
  compact,
  className,
  ...rest
}: {
  session: RemoteSession;
  compact?: boolean;
  where?: PanelPlace | null;
  deviceId?: string;
  onReorder?: SessionReorder;
  onOpen?: () => void;
  device?: string;
  place?: RowPlace;
  parent?: ReactNode;
  family?: ReactNode;
} & Omit<ComponentProps<"button">, "type" | "onClick" | "children" | "title">) {
  const { t, i18n } = useTranslation();
  const group = remoteGroupOf(session);
  const duration = useDurationLabel(session.since);
  const title = remoteTitle(session.title);
  const Icon =
    session.kind === "claude" ? ClaudeIcon : session.kind === "codex" ? CodexIcon : SquareTerminal;
  const selected = where === "shown" || rest["aria-current"] === true;
  const state = t(remoteStateLook(session.state).labelKey);
  const message =
    session.waiting?.text ??
    (session.limitWait
      ? t("chat.limit_resume.status", {
          time: resumeTimeText(session.limitWait.at, Date.now(), i18n.language),
        })
      : session.last);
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
        mark={<Icon aria-hidden className={cn("size-3.5 shrink-0", MARK_TINT[session.kind])} />}
        title={title}
        tooltip={session.last ? `${title}\n${session.last}` : title}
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
        title={session.last ? `${title}\n${session.last}` : title}
        data-testid="remote-session-row"
      />
      <SessionRowLines
        icon={<Icon aria-hidden className="size-3.5 shrink-0" />}
        title={title}
        sign={sign}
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
  const Icon =
    target.kind === "claude" ? ClaudeIcon : target.kind === "codex" ? CodexIcon : SquareTerminal;
  return (
    <>
      {showDevice && <DeviceChip name={target.deviceName} />}
      <Icon aria-hidden className="size-3 shrink-0" />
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
