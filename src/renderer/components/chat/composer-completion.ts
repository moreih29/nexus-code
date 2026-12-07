import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { appCommandsBeside, listedCommands } from "../../services/chat/app-commands";
import {
  applyCompletion,
  completionAt,
  isFolder,
  matchCommands,
  type TypedToken,
} from "../../services/chat/composer-input";
import type { CommandInfo } from "../../services/chat/model";
import { type useChatNotes, useRecentChatNotes } from "../../services/notes/chat-notes";
import { type NoteChoice, noteChoices } from "../../services/notes/choices";
import type { CompletionItem } from "./completion-menu";
import type { ComposerController } from "./composer-draft";

const SUGGEST_DELAY_MS = 100;
const SUGGEST_RETRY_MS = 500;

export function useComposerCompletion({
  text,
  setText,
  areaRef,
  controller,
  cliCommands,
  ownCommands,
  appCommands,
  chatNotes,
  setNoteChips,
}: {
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  areaRef: RefObject<HTMLTextAreaElement | null>;
  controller: ComposerController;
  cliCommands: readonly CommandInfo[] | undefined;
  ownCommands: readonly CommandInfo[] | undefined;
  appCommands: boolean;
  chatNotes: ReturnType<typeof useChatNotes>;
  setNoteChips: Dispatch<SetStateAction<NoteChoice[]>>;
}) {
  const { t } = useTranslation();
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = pendingCaret.current;
    const area = areaRef.current;
    if (at === null || !area) return;
    pendingCaret.current = null;
    area.setSelectionRange(at, at);
    setCaret(at);
  });
  const edit = (next: string, at: number, typed: TypedToken | null = null) => {
    typedRef.current = typed;
    setText(next);
    pendingCaret.current = at;
    areaRef.current?.focus();
  };

  const typedRef = useRef<TypedToken | null>(null);
  const completion = completionAt(text, caret, typedRef.current?.start ?? null);
  const completionKey = completion ? `${completion.kind}:${completion.start}` : null;
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    if (completionKey === null) setDismissed(null);
  }, [completionKey]);
  const menuOpen = focused && completion !== null && completionKey !== dismissed;
  const commands = useMemo(() => {
    if (!menuOpen || completion?.kind !== "command") return [];
    if (ownCommands) return matchCommands([...ownCommands], completion.query);
    const cli = cliCommands ?? [];
    const own = appCommands
      ? appCommandsBeside(cli, (name) => t(`chat.commands.describe.${name}`))
      : [];
    return matchCommands([...listedCommands(cli), ...own], completion.query);
  }, [menuOpen, completion?.kind, completion?.query, cliCommands, t, appCommands, ownCommands]);
  const [suggested, setSuggested] = useState<string[]>([]);
  const listing = !ownCommands && !cliCommands;
  const noneMatch = menuOpen && completion?.kind === "command" && commands.length === 0 && !listing;
  const fileQuery = menuOpen && completion?.kind === "file" ? completion.query : null;
  const recent = useRecentChatNotes(fileQuery !== null);
  const untitled = t("notes:panel.untitled");
  const matchingNotes =
    chatNotes && fileQuery !== null
      ? noteChoices(chatNotes.notes ?? [], recent ?? [], fileQuery, untitled)
      : [];
  const [filesFor, setFilesFor] = useState<string | null>(null);
  useEffect(() => {
    if (fileQuery === null) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = (again: boolean) => {
      controller
        .fileSuggestions(fileQuery)
        .then((paths) => {
          if (!live) return;
          setSuggested(paths);
          setFilesFor(fileQuery);
          if (paths.length === 0 && again) timer = setTimeout(() => ask(false), SUGGEST_RETRY_MS);
        })
        .catch(() => {});
    };
    timer = setTimeout(() => ask(true), SUGGEST_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [fileQuery, controller]);
  const items: CompletionItem[] =
    completion?.kind === "command"
      ? commands.map((c) => ({
          key: c.name,
          label: `/${c.name}`,
          hint: c.argumentHint || undefined,
          detail: c.description,
          icon: "command" as const,
        }))
      : fileQuery !== null
        ? [
            ...matchingNotes.map((note) => ({
              key: `note:${note.noteId}`,
              label: note.title || untitled,
              hint: note.linked ? t("notes:connections.linkedNote") : undefined,
              icon: "note" as const,
              note,
            })),
            ...(filesFor === fileQuery ? suggested : []).map((path) => ({
              key: path,
              label: path,
              icon: isFolder(path) ? ("folder" as const) : ("file" as const),
            })),
          ]
        : [];
  const [activeIndex, setActiveIndex] = useState(0);
  const active = Math.min(activeIndex, Math.max(0, items.length - 1));
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new token or query starts at the top
  useEffect(() => setActiveIndex(0), [completionKey, completion?.query]);
  const pick = (index: number) => {
    if (!completion) return;
    const item = items[index];
    if (!item) return;
    if (item.note) {
      const note = item.note;
      setNoteChips((prev) =>
        prev.some(({ noteId }) => noteId === note.noteId) ? prev : [...prev, note],
      );
      edit(text.slice(0, completion.start) + text.slice(completion.end), completion.start);
      return;
    }
    const next = applyCompletion(
      text,
      completion,
      completion.kind === "command"
        ? { kind: "command", name: item.key }
        : { kind: "file", path: item.key },
    );
    edit(next.text, next.caret, next.open);
  };

  const insertTrigger = (trigger: "/" | "@") => {
    if (trigger === "/") {
      edit(text.startsWith("/") ? text : `/${text}`, 1);
      return;
    }
    const at = Math.min(caret, text.length);
    const space = at > 0 && !/\s/.test(text[at - 1]) ? " " : "";
    const token = { start: at + space.length, caret: at + space.length + 1 };
    edit(`${text.slice(0, at)}${space}@${text.slice(at)}`, token.caret, token);
  };
  return {
    setCaret,
    setFocused,
    typedRef,
    completion,
    completionKey,
    setDismissed,
    menuOpen,
    listing,
    noneMatch,
    items,
    active,
    setActiveIndex,
    pick,
    insertTrigger,
    untitled,
  };
}
