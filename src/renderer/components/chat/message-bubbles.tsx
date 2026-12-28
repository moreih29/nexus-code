import {
  Bot,
  Check,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  CircleSlash,
  CircleX,
  GitFork,
  MessageSquareShare,
  RotateCcw,
  SquareTerminal,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RELAY_MARK } from "../../../shared/chat/relay";
import { shownNoteText, splitNoteMentions } from "../../../shared/notes/line-report";
import { shortId } from "../../../shared/util/short-id";
import { revealInWorkspace } from "../../services/agent-sessions/actions";
import { type FileLinkSource, FileLinkSourceContext } from "../../services/chat/chat-files";
import { splitAttachments } from "../../services/chat/composer-input";
import { shownFailure } from "../../services/chat/failure-text";
import type {
  MessageSource,
  ReceivedItem,
  ShellItem,
  TaskEndItem,
  UserItem,
} from "../../services/chat/model";
import { revealTabById } from "../../services/chat/open-beside";
import { exitCodeOf } from "../../services/chat/panel";
import { RELAY_KINDS } from "../../services/chat/relayed";
import { remoteDisplayName } from "../../services/remote/display-name";
import { showPeerSession } from "../../services/remote/show-peer";
import { isAgentViewShown } from "../../state/stores/agent-view";
import { useTabsStore } from "../../state/stores/tabs";
import { cn } from "../../utils/cn";
import { CopyButton } from "../ui/copy-button";
import { IconButton } from "../ui/icon-button";
import { useAgentContext } from "./chat-agent";
import { ChatImage } from "./chat-image";
import { AttachedFile, MentionedNoteChip } from "./message-attachments";
import { MessageTime } from "./message-notices";
import type { ItemContext } from "./message-types";

const NAMED_SOURCES: ReadonlySet<string> = new Set(["peer", "channel", "coordinator"]);

const RECEIVED_LINES = 6;

export function ReceivedBubble({ item }: { item: ReceivedItem }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { kind, name } = item.from;
  const what = NAMED_SOURCES.has(kind)
    ? t(`chat.received.${name ? "from_" : ""}${kind}`)
    : t("chat.received.from_kind", { kind });
  const { text, files } = splitAttachments(item.text);
  const images = item.images ?? [];
  const long = text.split("\n").length > RECEIVED_LINES || text.length > 600;
  return (
    <div className="group/received flex flex-col items-start gap-1" data-testid="chat-received">
      <span className="flex max-w-[85%] items-center gap-1.5 text-app-micro text-muted-foreground">
        <MessageSquareShare
          className="size-3.5 shrink-0 text-[var(--chat-received-fg)]"
          aria-hidden
        />
        {RELAY_KINDS.has(kind) ? (
          <RelaySenderLine from={item.from} />
        ) : (
          <>
            {name && (
              <span className="min-w-0 truncate font-medium text-[var(--chat-received-fg)]">
                {name}
              </span>
            )}
            <span className="shrink-0">{what}</span>
          </>
        )}
      </span>
      {images.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {images.map((_, i) => (
            <ChatImage
              // biome-ignore lint/suspicious/noArrayIndexKey: a message's images keep their order
              key={i}
              images={images}
              index={i}
              size="thumbnail"
              className="max-h-32 max-w-48 rounded-(--radius-control) border border-border object-cover"
            />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap gap-1.5">
          {files.map((path) => (
            <AttachedFile key={path} path={path} namedOnly />
          ))}
        </div>
      )}
      {text && (
        <div className="max-w-[85%] rounded-(--radius-raised) bg-[var(--chat-received-bg)] px-3 py-2 text-app-body select-text">
          <div
            className={cn(
              "whitespace-pre-wrap break-words",
              long && !open && "line-clamp-6 max-h-[9.5em] overflow-hidden",
            )}
          >
            {text}
          </div>
          {long && (
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="mt-1 text-app-micro text-[var(--chat-received-fg)] hover:underline"
            >
              {open ? t("chat.received.less") : t("chat.received.more")}
            </button>
          )}
        </div>
      )}
      <div className="flex items-center gap-1 text-app-micro text-muted-foreground opacity-0 group-focus-within/received:opacity-100 group-hover/received:opacity-100">
        <MessageTime at={item.at} />
        {text && <CopyButton text={text} label={t("chat.copy")} />}
      </div>
    </div>
  );
}

function showTab(workspaceId: string, tabId: string): void {
  if (isAgentViewShown()) revealTabById(workspaceId, tabId);
  else revealInWorkspace({ workspaceId, tabId });
}

function RelaySenderLine({ from }: { from: MessageSource }) {
  const { t } = useTranslation();
  const { workspaceId, tabId, device } = from;
  const title = useTabsStore((s) =>
    !device && workspaceId && tabId ? s.byWorkspace[workspaceId]?.[tabId]?.title : undefined,
  );
  if (device) return <PeerSenderLine from={from} device={device} />;
  if (from.kind === "manager") {
    return <span className="shrink-0">{t("chat.received.manager")}</span>;
  }
  if (from.kind === "app") {
    return <span className="shrink-0">{t("chat.received.app")}</span>;
  }
  if (from.kind === "terminal" && !from.agent) {
    return <span className="shrink-0">{t("chat.received.unknown")}</span>;
  }
  const name = title || from.name;
  const closed = title === undefined && tabId !== undefined;
  const agent = from.agent === "codex" ? "Codex" : "Claude Code";
  const what =
    from.kind === "terminal"
      ? t("chat.received.from_terminal", { agent })
      : t(name ? "chat.received.from_tab" : "chat.received.tab");
  const nameClass = "min-w-0 truncate font-medium text-[var(--chat-received-fg)]";
  return (
    <>
      {name &&
        (workspaceId && tabId && !closed ? (
          <button
            type="button"
            className={cn(nameClass, "hover:underline")}
            title={t("chat.received.show_tab")}
            onClick={() => showTab(workspaceId, tabId)}
          >
            {name}
          </button>
        ) : (
          <span className={nameClass}>{name}</span>
        ))}
      <span className="shrink-0">
        {what}
        {closed && ` · ${t("chat.received.closed")}`}
      </span>
    </>
  );
}

function PeerSenderLine({
  from,
  device,
}: {
  from: MessageSource;
  device: { id: string; name: string };
}) {
  const { t } = useTranslation();
  const { workspaceId, tabId } = from;
  const agent = from.agent === "codex" ? "Codex" : "Claude Code";
  const what =
    from.kind === "manager"
      ? t("chat.received.manager")
      : from.kind === "terminal"
        ? t("chat.received.from_terminal", { agent })
        : t("chat.received.from_tab");
  const deviceName = remoteDisplayName(device.name);
  const tabName = remoteDisplayName(from.name);
  const label = tabName && from.kind !== "manager" ? `${deviceName} · ${tabName}` : deviceName;
  const nameClass = "min-w-0 truncate font-medium text-[var(--chat-received-fg)]";
  return (
    <>
      {workspaceId && tabId ? (
        <button
          type="button"
          className={cn(nameClass, "hover:underline")}
          title={t("chat.received.show_tab")}
          onClick={() =>
            void showPeerSession({
              device,
              workspaceId,
              tabId,
              kind:
                from.kind === "terminal" ? "terminal" : from.agent === "codex" ? "codex" : "claude",
              title: tabName || shortId(tabId),
            })
          }
        >
          {label}
        </button>
      ) : (
        <span className={nameClass}>{label}</span>
      )}
      <span className="shrink-0">{what}</span>
    </>
  );
}

function namedIn(summary: string | undefined): string | undefined {
  return summary?.match(/"([\s\S]+)"/)?.[1];
}

const AGENT_TASKS: ReadonlySet<string> = new Set([
  "local_agent",
  "remote_agent",
  "in_process_teammate",
]);

export function TaskEndRow({ item, ctx }: { item: TaskEndItem; ctx: ItemContext }) {
  const { t } = useTranslation();
  const show = ctx.actions?.taskShower?.(item);
  const agent =
    (item.taskType !== undefined && AGENT_TASKS.has(item.taskType)) ||
    (item.taskType === undefined && /^Agent\b/.test(item.summary ?? ""));
  const state =
    item.status === "completed" ? "completed" : item.status === "failed" ? "failed" : "stopped";
  const what = item.description ?? namedIn(item.summary) ?? item.summary ?? item.taskId;
  const exitCode = exitCodeOf(item.summary);
  const body = (
    <>
      {state === "completed" ? (
        <CircleCheck className="size-3.5 shrink-0 text-[var(--git-status-added-fg)]" aria-hidden />
      ) : state === "failed" ? (
        <CircleX className="size-3.5 shrink-0 text-[var(--state-error-fg)]" aria-hidden />
      ) : (
        <CircleSlash className="size-3.5 shrink-0" aria-hidden />
      )}
      {agent && <Bot className="size-3.5 shrink-0" aria-hidden />}
      <span className={cn("shrink-0", state === "failed" && "text-[var(--state-error-fg)]")}>
        {t(`chat.task_end.${agent ? "agent" : "job"}_${state}`)}
      </span>
      <span className="min-w-0 truncate text-foreground/80">{what}</span>
      {exitCode !== undefined && exitCode !== 0 && (
        <span className="shrink-0">{t("chat.panel.jobs.exit_code", { code: exitCode })}</span>
      )}
      <MessageTime at={item.at} />
    </>
  );
  const row = "flex max-w-full items-center gap-1.5 text-app-micro text-muted-foreground";
  return (
    <div className="flex" data-testid="chat-task-end" title={item.summary}>
      {show ? (
        <button
          type="button"
          onClick={show}
          className={cn(row, "rounded-(--radius-control) text-left hover:text-foreground")}
        >
          {body}
          <ChevronRight className="size-3 shrink-0" aria-hidden />
        </button>
      ) : (
        <div className={row}>{body}</div>
      )}
    </div>
  );
}

export function ShellCard({ item }: { item: ShellItem }) {
  const { t } = useTranslation();
  const out = [item.stdout, item.stderr].filter(Boolean).join("\n");
  return (
    <div className="flex flex-col items-end gap-1" data-testid="chat-shell">
      <span className="flex items-center gap-1 text-app-micro text-muted-foreground">
        <SquareTerminal className="size-3.5" aria-hidden />
        {t("chat.shell.ran")}
      </span>
      <div className="max-w-[85%] overflow-hidden rounded-(--radius-raised) border border-border font-mono text-app-ui-sm select-text">
        {item.command && (
          <div className="whitespace-pre-wrap break-words bg-muted px-3 py-1.5">
            <span className="text-muted-foreground select-none">$ </span>
            {item.command}
          </div>
        )}
        {out && (
          <pre className="app-scrollbar max-h-48 overflow-auto whitespace-pre-wrap break-words px-3 py-1.5 text-muted-foreground">
            {out}
          </pre>
        )}
      </div>
    </div>
  );
}

export function UserBubble({ item, ctx }: { item: UserItem; ctx: ItemContext }) {
  const { t } = useTranslation();
  const agent = useAgentContext();
  const { actions } = ctx;
  const taken = item.uuid !== undefined;
  const optimistic = item.optimistic;
  const parts = splitAttachments(item.text);
  const mentions = splitNoteMentions(optimistic ? item.text : parts.text);
  const text = shownNoteText(mentions.text);
  const files = optimistic?.fileNames ?? parts.files;
  const status = optimistic?.status;
  const submittedAt = optimistic?.submittedAt;
  const source = useMemo<FileLinkSource>(() => ({ kind: "user", itemKey: item.key }), [item.key]);
  useEffect(() => {
    if (!import.meta.env.DEV || submittedAt === undefined) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        performance.clearMeasures("peer-chat.submit-to-painted-frame");
        performance.measure("peer-chat.submit-to-painted-frame", {
          start: submittedAt,
          end: performance.now(),
        });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [submittedAt]);
  return (
    <FileLinkSourceContext.Provider value={source}>
      <div className="group/user flex flex-col items-end gap-1">
        {item.images.length > 0 && (
          <div className="flex flex-wrap justify-end gap-1.5">
            {item.images.map((_, i) => (
              <ChatImage
                // biome-ignore lint/suspicious/noArrayIndexKey: a message's images keep their order
                key={i}
                images={item.images}
                index={i}
                size="thumbnail"
                className="max-h-32 max-w-48 rounded-(--radius-control) border border-border object-cover"
              />
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
            {files.map((path) => (
              <AttachedFile
                key={path}
                path={path}
                namedOnly={optimistic !== undefined || item.text.startsWith(RELAY_MARK)}
              />
            ))}
          </div>
        )}
        {mentions.notes.length > 0 && (
          <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
            {mentions.notes.map((note) => (
              <MentionedNoteChip key={note.noteId} note={note} />
            ))}
          </div>
        )}
        {text && (
          <div className="max-w-[85%] rounded-(--radius-raised) bg-[var(--chat-user-bg)] px-3 py-2 text-app-body whitespace-pre-wrap break-words select-text">
            {text}
          </div>
        )}
        {optimistic ? (
          <div className="flex items-center gap-2 text-app-micro text-muted-foreground">
            <span role="status" title={optimistic.error && shownFailure(optimistic.error)}>
              {t(`chat.message.peer_${status}`, {
                context: optimistic.queued ? "queued" : undefined,
              })}
            </span>
            {(status === "failed" || status === "unconfirmed") && actions?.onRecoverSubmission && (
              <button
                type="button"
                className="rounded-(--radius-control) px-1 text-primary hover:bg-[var(--state-hover-bg)]"
                onClick={() => actions.onRecoverSubmission?.(item.key)}
              >
                {t("chat.message.peer_recover")}
              </button>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1 text-app-micro text-muted-foreground">
            <div className="flex items-center gap-1 opacity-0 group-focus-within/user:opacity-100 group-hover/user:opacity-100">
              <MessageTime at={item.at} />
              {item.text && <CopyButton text={item.text} label={t("chat.copy")} />}
              {actions?.onRewind && (actions.canRewindItem?.(item) ?? taken) && (
                <IconButton
                  label={actions.running ? t("chat.rewind.busy", agent) : t("chat.rewind.action")}
                  blocked={actions.running}
                  onClick={() => actions.onRewind?.(item)}
                >
                  <RotateCcw className="size-3.5" />
                </IconButton>
              )}
              {actions?.onFork && (actions.canForkItem?.(item) ?? taken) && (
                <IconButton label={t("chat.fork.from_user")} onClick={() => actions.onFork?.(item)}>
                  <GitFork className="size-3.5" />
                </IconButton>
              )}
            </div>
            <span
              title={
                item.state === "taken" ? t("chat.message.taken", agent) : t("chat.message.sent")
              }
              role="img"
              aria-label={
                item.state === "taken" ? t("chat.message.taken", agent) : t("chat.message.sent")
              }
            >
              {item.state === "taken" ? (
                <CheckCheck className="size-3.5" />
              ) : (
                <Check className="size-3.5" />
              )}
            </span>
          </div>
        )}
      </div>
    </FileLinkSourceContext.Provider>
  );
}
