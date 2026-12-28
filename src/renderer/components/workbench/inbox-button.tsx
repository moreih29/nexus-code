import { Inbox } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SessionActivity } from "../../../shared/claude/activity";
import { COMMANDS } from "../../../shared/keybindings/commands";
import type { WorkspaceMeta } from "../../../shared/types/workspace";
import { shortId } from "../../../shared/util/short-id";
import { useNow } from "../../hooks/use-now";
import { shortcutFor } from "../../keybindings/shortcut-labels";
import { type InboxItem, isRemoteItem } from "../../services/agent-sessions/inbox";
import { plainPreview } from "../../services/agent-sessions/preview";
import { waitMessage } from "../../services/agent-sessions/row-wait";
import { useSessionActivity } from "../../services/agent-sessions/use-family";
import { useRowFacts } from "../../services/agent-sessions/use-row-facts";
import { remoteRowFacts } from "../../services/agent-view/remote-session-tree";
import { useAllInbox } from "../../services/agent-view/use-all-inbox";
import { remoteDisplayName } from "../../services/remote/display-name";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import { AgentBadge, durationLabel, StateGlyph, stateLabel } from "../agent-list/session-status";
import { DeviceChip } from "../agent-view/remote-session-row";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { IconButton } from "../ui/icon-button";
import { goToInboxItem, goToNextWaiting, markInboxRead } from "./inbox-actions";

export function InboxButton() {
  const { t } = useTranslation();
  const inbox = useAllInbox();
  const [open, setOpen] = useState(false);
  const now = useNow(open);
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const waiting = inbox.items.filter((item) => item.session.phase === "attention");
  const done = inbox.items.filter((item) => item.session.phase === "done");
  const activity = useSessionActivity(
    [...new Set(waiting.flatMap((item) => (isRemoteItem(item) ? [] : [item.workspace.id])))].sort(),
    open,
  );
  const nextShortcut = shortcutFor(COMMANDS.sessionNextWaiting);
  const wentToTerminal = useRef(false);
  const go = (item: InboxItem) => {
    wentToTerminal.current = true;
    goToInboxItem(item);
  };

  return (
    <DropdownMenuRoot onOpenChange={setOpen}>
      <DropdownMenuTrigger>
        <IconButton
          label={t("inbox.title")}
          aria-label={t("inbox.aria", { count: inbox.attention })}
          size="md"
          className="app-no-drag relative"
        >
          <Inbox className="size-4" aria-hidden="true" />
          {inbox.attention > 0 ? (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-(--state-warning-fg) px-1 text-app-micro font-semibold leading-none text-background tabular-nums"
            >
              {inbox.attention > 9 ? "9+" : inbox.attention}
            </span>
          ) : inbox.unread > 0 ? (
            <span
              aria-hidden="true"
              className="absolute top-1 right-1 size-1.5 rounded-full bg-(--tab-claude-attention-fg)"
            />
          ) : null}
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (!wentToTerminal.current) return;
          wentToTerminal.current = false;
          event.preventDefault();
        }}
      >
        <div className="w-[340px]">
          {inbox.items.length === 0 && (
            <DropdownMenuItem disabled>{t("inbox.empty")}</DropdownMenuItem>
          )}
          {waiting.length > 0 && <DropdownMenuLabel>{t("inbox.waiting")}</DropdownMenuLabel>}
          {waiting.map((item) => (
            <InboxRow
              key={item.session.key}
              item={item}
              activity={activity.get(item.session.key)}
              workspaces={workspaces}
              now={now}
              onGo={go}
            />
          ))}
          {done.length > 0 && <DropdownMenuLabel>{t("inbox.done")}</DropdownMenuLabel>}
          {done.map((item) => (
            <InboxRow
              key={item.session.key}
              item={item}
              workspaces={workspaces}
              now={now}
              onGo={go}
            />
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={inbox.items.length === 0}
            onSelect={() => {
              wentToTerminal.current = true;
              void goToNextWaiting();
            }}
          >
            {t("inbox.next")}
            {nextShortcut && <DropdownMenuShortcut>{nextShortcut}</DropdownMenuShortcut>}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={done.length === 0} onSelect={() => markInboxRead(done)}>
            {t("inbox.mark_read")}
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

function InboxRow({
  item,
  activity,
  workspaces,
  now,
  onGo,
}: {
  item: InboxItem;
  activity?: SessionActivity;
  workspaces: readonly WorkspaceMeta[];
  now: number;
  onGo: (item: InboxItem) => void;
}) {
  const { session } = item;
  const remote = isRemoteItem(item) ? item.remote : undefined;
  const facts = useRowFacts(session, activity);
  const { wait } = remote ? remoteRowFacts(remote.listed ?? {}) : facts;
  const duration = durationLabel(session.since, now);
  const detail = wait
    ? waitMessage(wait)
    : session.message
      ? plainPreview(session.message)
      : session.prompt;
  return (
    <DropdownMenuItem onSelect={() => onGo(item)}>
      <span className="grid min-w-0 flex-1 grid-cols-[12px_minmax(0,1fr)] items-center gap-x-1.5 gap-y-0.5 py-0.5">
        <StateGlyph state={session.state} />
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0">{stateLabel(session)}</span>
          <span className="truncate text-muted-foreground">· {placeLabel(item, workspaces)}</span>
          {remote && <DeviceChip name={remote.peer.name} />}
          <AgentBadge agent={session.agent} />
          {duration && (
            <span className="ml-auto shrink-0 pl-2 text-muted-foreground">{duration}</span>
          )}
        </span>
        {detail && <span className="col-start-2 truncate text-muted-foreground">{detail}</span>}
      </span>
    </DropdownMenuItem>
  );
}

function placeLabel(item: InboxItem, workspaces: readonly WorkspaceMeta[]): string {
  if (!isRemoteItem(item)) return workspaceLabel(item.workspace, workspaces);
  const { workspace, parent } = item.remote;
  return [parent?.name, workspace?.name ?? shortId(item.session.workspaceId)]
    .flatMap((name) => (name === undefined ? [] : [remoteDisplayName(name)]))
    .join(" / ");
}

function workspaceLabel(workspace: WorkspaceMeta, workspaces: readonly WorkspaceMeta[]): string {
  const parentId = workspace.task?.parentId;
  const parent = parentId ? workspaces.find((w) => w.id === parentId) : undefined;
  return parent ? `${parent.name} / ${workspace.name}` : workspace.name;
}
