import { Square } from "lucide-react";
import {
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { RelayedMessage } from "../../../shared/chat/relay";
import { useFitStep } from "../../hooks/use-fit-step";
import { firstVersionOf } from "../../services/chat/claude/versions";
import { followTyped } from "../../services/chat/composer-input";
import type { PeerSendState } from "../../services/chat/composer-submit";
import { type CommandInfo, isWaiting, type ModelInfo } from "../../services/chat/model";
import { modelPickerOf } from "../../services/chat/model-picker";
import { withRelayed } from "../../services/chat/relayed";
import type { ChatTabState, RevealPart } from "../../services/chat/store";
import { useChatNotes } from "../../services/notes/chat-notes";
import { useChatFontStyle } from "../../state/stores/chat-font";
import { cn } from "../../utils/cn";
import { IconButton } from "../ui/icon-button";
import { ChatAgentContext, useAgentContext } from "./chat-agent";
import { CompletionMenu } from "./completion-menu";
import { useAttachFiles, useFileDrop } from "./composer-attach";
import {
  composerHint,
  EffortChip,
  FIT,
  ModeChip,
  ModelChip,
  SendButton,
  showError,
} from "./composer-chips";
import { useComposerCompletion } from "./composer-completion";
import {
  type ComposerComposition,
  type ComposerController,
  EMPTY_DRAFT,
  type FailedDraft,
  useLocalDraft,
} from "./composer-draft";
import { fitTextHeight, observeTextHeight } from "./composer-height";
import { AddMenu, AttachmentStrip, ComposerQueue, DropCue } from "./composer-parts";
import { useComposerSubmit, useTakeBack } from "./composer-send";
import { DictationOverlay, MicButton, useComposerDictation } from "./dictation";
import type { InstructionsChipSlot } from "./session-instructions-chip";

interface ComposerProps {
  controller: ComposerController;
  state: ChatTabState;
  fallbackModels?: readonly ModelInfo[];
  instructions?: (slot: InstructionsChipSlot) => ReactNode;
  relayed?: readonly RelayedMessage[];
  local: boolean;
  placeholder?: string;
  above?: React.ReactNode;
  below?: React.ReactNode;
  onCommand?: (text: string) => boolean;
  appCommands?: boolean;
  commands?: readonly CommandInfo[];
  takesDraft?: boolean;
  peerSend?: PeerSendState;
  composition?: ComposerComposition;
}

export const Composer = memo(function Composer({
  controller,
  state,
  fallbackModels,
  instructions,
  relayed,
  local,
  placeholder,
  above,
  below,
  onCommand,
  appCommands = true,
  commands: ownCommands,
  takesDraft = true,
  peerSend,
  composition,
}: ComposerProps) {
  const { t } = useTranslation();
  const agent = useAgentContext();
  const program = useContext(ChatAgentContext);
  const localDraft = useLocalDraft(composition ? undefined : controller.key);
  const { text, images, setText, setImages } = composition ?? localDraft;
  const files = composition?.files ?? localDraft.files;
  const setFiles = composition?.setFiles ?? localDraft.setFiles;
  const chatNotes = useChatNotes();
  const setNoteChips = localDraft.setNotes;
  const notes = chatNotes ? localDraft.notes : EMPTY_DRAFT.notes;
  const [failedDrafts, setFailedDrafts] = useState<FailedDraft[]>([]);
  const [sending, setSending] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { addFiles, readingAttachments, attachmentReads } = useAttachFiles({
    local,
    setImages,
    setFiles,
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const { model, phase } = state;
  const picker = modelPickerOf(program, model, {
    profileDefault: controller.claudeProfileDefaultModel,
    fallbackModels,
    defaultLabel: t("settings:profiles.connection.default"),
  });
  const running = model.running;
  const blocked = phase === "not-found" || phase === "held" || phase === "starting";
  const dictation = useComposerDictation({
    items: model.items,
    text,
    setText,
    areaRef,
    disabled: blocked,
  });
  const hasText = text.trim() !== "" || images.length > 0 || files.length > 0 || notes.length > 0;
  const canSend =
    !blocked &&
    (peerSend === undefined || peerSend.ready || peerSend.until !== undefined) &&
    hasText &&
    !sending &&
    !readingAttachments &&
    dictation.phase !== "starting";
  const listening = dictation.phase === "starting" || dictation.phase === "listening";
  const hint = placeholder ?? composerHint(t, running, program);
  const held = running && model.items.some(isWaiting);
  const waiting = useMemo(
    () => withRelayed(model.items.filter(isWaiting), relayed).filter(isWaiting),
    [model.items, relayed],
  );
  const canWithdraw = !!controller.withdraw && controller.supports("cancel_async_message");
  const lastTakeBack = state.queue.findLast(
    (item) => item.status !== "sending" && item.status !== "unconfirmed",
  );
  const canTakeBack = lastTakeBack !== undefined || (canWithdraw && waiting.length > 0);

  const footerRef = useRef<HTMLDivElement>(null);
  type FooterMenu = RevealPart | "instructions";
  const [menuOf, setMenuOf] = useState<FooterMenu | null>(null);
  const kept = (part: FooterMenu) => state.reveal?.part === part || menuOf === part;
  const onMenu = (part: FooterMenu) => (open: boolean) =>
    setMenuOf((now) => (open ? part : now === part ? null : now));
  const fit = useFitStep(
    footerRef,
    `${model.permissionMode}|${picker.label}|${model.effort}|${picker.models.length}|${model.process}|${running}|${hasText}|${menuOf}|${state.reveal?.part}|${dictation.phase}|${!!instructions}`,
    FIT.WRAP,
  );

  const cliCommands = model.init?.commands ?? model.slashCommands;
  const {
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
  } = useComposerCompletion({
    text,
    setText,
    areaRef,
    controller,
    cliCommands,
    ownCommands,
    appCommands,
    chatNotes,
    setNoteChips,
  });

  const font = useChatFontStyle();
  // biome-ignore lint/correctness/useExhaustiveDependencies: fits again as the text, placeholder or font changes
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (area) fitTextHeight(area, rootRef.current?.parentElement);
  }, [text, hint, font]);
  useEffect(() => {
    const area = areaRef.current;
    if (area) return observeTextHeight(area, rootRef.current?.parentElement);
  }, []);

  const submit = useComposerSubmit({
    controller,
    composition,
    localDraft,
    chatNotes,
    dictation,
    canSend,
    blocked,
    running,
    onCommand,
    peerSend,
    attachmentReads,
    setSending,
    setFailedDrafts,
  });

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (dictation.active && dictation.phase !== "stopping") {
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        dictation.toggle();
      }
      return;
    }
    if (e.currentTarget.dataset.cardKeys !== undefined) return;
    if (noneMatch && e.key === "Escape") {
      e.preventDefault();
      setDismissed(completionKey);
      return;
    }
    if (menuOpen && items.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActiveIndex((active + step + items.length) % items.length);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) || e.key === "Tab") {
        e.preventDefault();
        if (
          images.length === 0 &&
          files.length === 0 &&
          notes.length === 0 &&
          e.key === "Enter" &&
          completion?.kind === "command" &&
          text.trim().toLowerCase() === `/${items[active]?.key}` &&
          !items[active]?.hint
        ) {
          void submit("send");
        } else pick(active);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(completionKey);
        return;
      }
    }
    if (
      e.key === "ArrowUp" &&
      !e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      canTakeBack &&
      e.currentTarget.selectionStart === 0 &&
      e.currentTarget.selectionEnd === 0
    ) {
      e.preventDefault();
      takeBackLast();
      return;
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (e.shiftKey) void submit("queue");
      else if (canSend) void submit("now");
      else if (held) void controller.readHeldNow?.().catch((err: Error) => showError(err));
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit("send");
    } else if (e.key === "Escape" && running) {
      e.preventDefault();
      void controller.interrupt().catch((err: Error) => showError(err));
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files];
    if (pasted.length === 0) return;
    e.preventDefault();
    void addFiles(pasted);
  };

  const { dropArea, dropping } = useFileDrop(rootRef, areaRef, addFiles);

  const draft = takesDraft ? state.draft : undefined;
  const tookDraft = useRef(0);
  useEffect(() => {
    if (!draft || draft.nonce === tookDraft.current) return;
    tookDraft.current = draft.nonce;
    setText((prev) => (prev ? `${prev}\n${draft.text}` : draft.text));
    setImages((prev) => [...prev, ...draft.images]);
    areaRef.current?.focus();
    controller.clearDraft();
  }, [draft, controller, setText, setImages]);

  const { takeBackWaiting, takeBackLast, pullBack, removeFailedDraft, restoreFailedDraft } =
    useTakeBack({
      controller,
      setText,
      setImages,
      areaRef,
      waiting,
      lastTakeBack,
      canWithdraw,
      localDraft,
      setFailedDrafts,
    });

  return (
    <div
      ref={rootRef}
      className="@container/composer shrink-0 border-t border-border pt-2 pb-3"
      data-testid="chat-composer"
      data-toast-avoid
    >
      {dropping && dropArea && createPortal(<DropCue />, dropArea)}
      <div className="mx-auto flex w-[calc(100%-2rem)] max-w-[860px] flex-col gap-2 @max-[120px]/composer:w-[calc(100%-0.5rem)]">
        {above}
        <ComposerQueue
          controller={controller}
          program={program}
          failedDrafts={failedDrafts}
          waiting={waiting}
          queue={state.queue}
          cliCommands={cliCommands}
          canWithdraw={canWithdraw}
          canTakeBack={canTakeBack}
          restoreFailedDraft={restoreFailedDraft}
          removeFailedDraft={removeFailedDraft}
          takeBackWaiting={takeBackWaiting}
          pullBack={pullBack}
        />
        <div
          className={cn(
            "relative rounded-(--radius-raised) border border-border bg-background focus-within:border-ring",
            dropping && "border-ring",
          )}
        >
          {menuOpen && completion && (
            <CompletionMenu
              kind={completion.kind}
              items={items}
              listing={listing}
              active={active}
              onPick={pick}
              onHover={setActiveIndex}
            />
          )}
          <AttachmentStrip
            images={images}
            notes={notes}
            files={files}
            untitled={untitled}
            setImages={setImages}
            setNoteChips={setNoteChips}
            setFiles={setFiles}
          />
          <div className="relative">
            <textarea
              ref={areaRef}
              value={text}
              onChange={(e) => {
                if (dictation.phase === "stopping") dictation.edited?.();
                const at = e.target.selectionStart;
                typedRef.current = followTyped(text, e.target.value, at, typedRef.current);
                setText(e.target.value);
                setCaret(at);
              }}
              onSelect={(e) => {
                const at = e.currentTarget.selectionStart;
                if (typedRef.current && typedRef.current.caret !== at) typedRef.current = null;
                setCaret(at);
              }}
              onFocus={() => {
                setFocused(true);
                dictation.onFocus();
              }}
              onBlur={() => setFocused(false)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              readOnly={dictation.active && dictation.phase !== "stopping"}
              rows={2}
              placeholder={listening ? t("voice.listeningPlaceholder") : hint}
              aria-label={t("chat.composer.aria", agent)}
              className={cn(
                "app-scrollbar block w-full resize-none bg-transparent px-3 py-2 text-app-body outline-none placeholder:text-muted-foreground",
                dictation.heard && "text-transparent caret-foreground",
                listening && "caret-transparent",
              )}
            />
            {dictation.heard && (
              <DictationOverlay
                text={text}
                heard={dictation.heard}
                areaRef={areaRef}
                className="px-3 py-2 text-app-body"
              />
            )}
          </div>
          <div
            ref={footerRef}
            className={cn(
              "flex items-center gap-1 overflow-hidden px-1.5 pb-1.5 @max-[64px]/composer:px-0.5",
              fit >= FIT.WRAP && "flex-wrap justify-end",
            )}
          >
            {fit < FIT.NO_MODE && (
              <ModeChip controller={controller} state={state} truncate={fit >= FIT.TRUNCATE_MODE} />
            )}
            {(fit < FIT.NO_MODEL || kept("model")) && (
              <ModelChip
                controller={controller}
                state={state}
                picker={picker}
                short={fit >= FIT.SHORT_MODEL}
                onMenu={onMenu("model")}
              />
            )}
            {(fit < FIT.NO_EFFORT || kept("effort")) && (
              <EffortChip
                controller={controller}
                state={state}
                levels={picker.current?.supportedEffortLevels ?? []}
                onMenu={onMenu("effort")}
              />
            )}
            {instructions &&
              (fit < FIT.NO_INSTRUCTIONS || kept("instructions")) &&
              instructions({
                compact: fit >= FIT.TRUNCATE_MODE,
                onMenu: onMenu("instructions"),
              })}
            {fit < FIT.WRAP && <div className="flex-1" />}
            {fit < FIT.NO_ADD && (
              <AddMenu
                onAttach={() => fileRef.current?.click()}
                onMention={
                  controller.supports("file_suggestions")
                    ? () => insertTrigger("@")
                    : t("chat.panel.needs_version", { version: firstVersionOf("file_suggestions") })
                }
                onCommand={
                  (ownCommands?.length ?? cliCommands?.length ?? 0) > 0
                    ? () => insertTrigger("/")
                    : undefined
                }
                returnFocus={() => areaRef.current?.focus()}
              />
            )}
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) void addFiles([...e.target.files]);
                e.target.value = "";
              }}
            />
            {(fit < FIT.NO_MIC || dictation.phase !== "idle") && (
              <MicButton dictation={dictation} compact={fit >= FIT.NO_MODEL} />
            )}
            {running && (
              <IconButton
                label={t("chat.composer.stop")}
                shortcut="Esc"
                size="md"
                onClick={() => void controller.interrupt().catch((err: Error) => showError(err))}
                disabled={model.interrupting}
              >
                <Square className="size-3.5 fill-current" />
              </IconButton>
            )}
            {(!running || hasText) && (
              <SendButton
                running={running}
                waits={!!controller.sendNow}
                program={program}
                onClick={() => void submit("send")}
                disabled={!canSend}
                keycap={fit < FIT.NO_KEYCAP}
              />
            )}
          </div>
        </div>
        {below}
      </div>
    </div>
  );
});
