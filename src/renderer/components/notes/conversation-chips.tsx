import { SquarePlus } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NoteLinkEntry } from "../../../shared/notes/links";
import { allSessions } from "../../services/agent-sessions/model";
import { useSessionFamily } from "../../services/agent-sessions/use-family";
import type { ListedSession } from "../../services/chat/sessions";
import {
  historyWorkspace,
  latestConversations,
  noteLocation,
  resolveConversation,
} from "../../services/notes/conversation";
import {
  conversationHistoryKey,
  readConversationHistory,
} from "../../services/notes/conversation-history";
import { storedTurnTarget, useStoredTurns } from "../../services/notes/stored-turns";
import { useNoteLinks } from "../../services/notes/use-links";
import { useAgentProfilesStore } from "../../state/stores/agent-profiles";
import { useTabsStore } from "../../state/stores/tabs";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../ui/dropdown-menu";

import {
  ConversationChip,
  type ConversationChipProps,
  type NotePlace,
  useConversationDisplay,
  useInsertLiveCard,
} from "./conversation-chip";

type ChipRows = ReturnType<typeof useConversationChips>;
const NoteConversations = createContext<ChipRows>([]);

export function useNoteConversations(): ChipRows {
  return useContext(NoteConversations);
}

export function useNoteConversationList() {
  return latestConversations(useNoteConversations());
}

export function NoteConversationLinks({
  note,
  isVisible,
  children,
}: {
  note: NotePlace;
  isVisible: boolean;
  children: ReactNode;
}) {
  const { workspaceId, noteId } = note;
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const workspace = workspaces.find((w) => w.id === workspaceId);
  const links = useNoteLinks(workspaceId, noteId, workspace && noteLocation(workspace, workspaces));
  const rows = useConversationChips(note, links, isVisible && links.length > 0);
  return <NoteConversations.Provider value={rows}>{children}</NoteConversations.Provider>;
}

export function ConversationChips() {
  const { t } = useTranslation("notes");
  const rows = useNoteConversationList();
  if (!rows.length) return null;
  return (
    <fieldset
      aria-label={t("conversations.title")}
      className="flex max-h-24 min-w-0 shrink-0 flex-wrap items-center gap-1.5 overflow-x-hidden overflow-y-auto border-b border-border px-6 py-2 app-scrollbar @max-[240px]/note:px-2"
    >
      <span className="mr-1 shrink-0 whitespace-nowrap text-app-micro text-muted-foreground @max-[240px]/note:hidden">
        {t("conversations.title")}
      </span>
      {rows.map(({ key, ...props }) => (
        <ConversationChip key={key} {...props} header />
      ))}
    </fieldset>
  );
}

export function NoteCardInsertMenu() {
  const { t } = useTranslation("notes");
  const rows = useNoteConversationList();
  if (!rows.length) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className="flex flex-1 items-center gap-2">
          <SquarePlus className="size-3.5" aria-hidden="true" />
          {t("connections.insertCard")}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {rows.map(({ key, ...props }) => (
          <NoteCardInsertItem key={key} {...props} />
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function NoteCardInsertItem(props: ConversationChipProps) {
  const { title, label, Icon } = useConversationDisplay(props);
  const { insertCard, inserting } = useInsertLiveCard(props, title);
  return (
    <DropdownMenuItem
      className="max-w-80 justify-start gap-1.5"
      disabled={inserting}
      onSelect={insertCard}
    >
      <Icon className="size-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate" title={title}>
        {title}
      </span>
      <span className="shrink-0 text-muted-foreground">· {label}</span>
    </DropdownMenuItem>
  );
}

function useConversationChips(note: NotePlace, links: NoteLinkEntry[], isVisible: boolean) {
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const tabsByWorkspace = useTabsStore((s) => s.byWorkspace);
  const config = useAgentProfilesStore((s) => s.config);
  const family = useSessionFamily(note.workspaceId, isVisible);
  const sessions = new Map(family && allSessions(family).map((s) => [s.key, s]));
  const stores = { noteWorkspaceId: note.workspaceId, workspaces, tabsByWorkspace };
  const rows = links.map((entry) => {
    const resolution = resolveConversation(entry.link, stores);
    const key =
      resolution.kind === "missing"
        ? conversationHistoryKey(entry.link, historyWorkspace(entry.link, stores))
        : undefined;
    return { entry, resolution, key: key && JSON.stringify(key) };
  });
  const request = JSON.stringify([...new Set(rows.flatMap((r) => (r.key ? [r.key] : [])))].sort());
  const [history, setHistory] = useState<Record<string, ListedSession[]>>({});
  useEffect(() => {
    if (!isVisible) return;
    let alive = true;
    const keys: string[] = JSON.parse(request);
    setHistory((current) =>
      Object.fromEntries(keys.flatMap((key) => (current[key] ? [[key, current[key]]] : []))),
    );
    for (const key of keys) {
      void readConversationHistory(JSON.parse(key), config)
        .catch(() => [])
        .then((sessions) => {
          if (alive) setHistory((current) => ({ ...current, [key]: sessions }));
        });
    }
    return () => {
      alive = false;
    };
  }, [isVisible, request, config]);
  const resolved = rows.map(({ entry, resolution, key }) => {
    const target =
      key && history[key]
        ? resolveConversation(entry.link, { ...stores, history: history[key] })
        : resolution;
    const session =
      target.kind === "open" || target.kind === "moved"
        ? sessions.get(`${target.workspace.id}:${target.tab.id}`)
        : undefined;
    return {
      entry,
      target,
      session,
      savedTarget: storedTurnTarget(target, session),
      note,
      checking: Boolean(key && !history[key]),
      onUnavailable: (sessions: ListedSession[]) => {
        if (key) setHistory((current) => ({ ...current, [key]: sessions }));
      },
    };
  });
  const found = useStoredTurns(
    resolved.flatMap(({ savedTarget }) => (savedTarget ? [savedTarget] : [])),
    isVisible,
  );
  return resolved.map(({ savedTarget, ...row }) => ({
    ...row,
    checking: row.checking || (savedTarget !== undefined && found === undefined),
    hasStoredTurns: savedTarget !== undefined && found?.has(JSON.stringify(savedTarget)),
  }));
}
