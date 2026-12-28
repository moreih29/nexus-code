import type { TFunction } from "i18next";
import { Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CHAT_MODES } from "../../../shared/sessions/chat-modes";
import { firstVersionOf } from "../../services/chat/claude/versions";
import { shownFailure } from "../../services/chat/failure-text";
import type { modelPickerOf } from "../../services/chat/model-picker";
import { type ChatTabState, type RevealPart, takeReveal } from "../../services/chat/store";
import { cn } from "../../utils/cn";
import { isMac } from "../../utils/platform";
import { showConfirmDialog } from "../ui/confirm-dialog";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Keycap } from "../ui/keycap";
import { showToast } from "../ui/toast";
import type { ChatAgent } from "./chat-agent";
import { COMPOSER_CHIP_CLASS } from "./composer-chip";

import type { ComposerController } from "./composer-draft";

interface ChipProps {
  controller: ComposerController;
  state: ChatTabState;
}

export function showError(err: Error): void {
  showToast({ kind: "error", message: shownFailure(err.message) });
}

function useRevealedMenu(
  controller: ComposerController,
  state: ChatTabState,
  part: RevealPart,
  unavailable: string | null,
  onMenu: (open: boolean) => void,
): [boolean, (open: boolean) => void] {
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onMenu(next);
  };
  const reveal = state.reveal?.part === part ? state.reveal.seq : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each ask once
  useEffect(() => {
    if (reveal === undefined) return;
    if (controller.revealed) controller.revealed(reveal);
    else takeReveal(controller.key, reveal);
    if (unavailable) showToast({ kind: "info", message: unavailable });
    else setOpen(true);
  }, [reveal]);
  return [open, setOpen];
}

const SEND_BUTTON_CLASS =
  "flex shrink-0 items-center gap-1 rounded-(--radius-control) bg-primary py-1.5 text-primary-foreground hover:opacity-90 disabled:pointer-events-none disabled:opacity-40";

export function SendButton({
  running,
  waits,
  program,
  onClick,
  disabled,
  keycap,
}: {
  running: boolean;
  waits: boolean;
  program: ChatAgent;
  onClick: () => void;
  disabled: boolean;
  keycap: boolean;
}) {
  const { t } = useTranslation();
  const queues = running && waits;
  const label = queues
    ? t("chat.composer.queue")
    : running
      ? t("chat.composer.steer")
      : t("chat.composer.send");
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={composerHint(t, running, program)}
      aria-label={label}
      className={cn(SEND_BUTTON_CLASS, keycap ? "pr-1.5 pl-2" : "px-2")}
      data-testid="chat-send"
    >
      <Send className="size-4" />
      {keycap && <Keycap>↵</Keycap>}
    </button>
  );
}

const CLAUDE_MODES = CHAT_MODES.claude;

const MODE_TINT: Record<string, string> = {
  auto: "text-[var(--state-success-fg)] hover:text-[var(--state-success-fg)]",
  acceptEdits: "text-[var(--syntax-function)] hover:text-[var(--syntax-function)]",
  plan: "text-[var(--state-info-fg)] hover:text-[var(--state-info-fg)]",
};

const bypassConfirmed = new Set<string>();

export function ModeChip({
  controller,
  state,
  truncate = false,
  side = "top",
}: ChipProps & { truncate?: boolean; side?: "top" | "bottom" }) {
  const { t } = useTranslation();
  const set = controller.modes ?? CLAUDE_MODES;
  const bypass = set.dangerous;
  const all = set.modes;
  const safe = all.filter((m) => m !== bypass);
  const label = (key: string) => t(`${set.prefix}.${key}`);
  const mode = state.model.permissionMode ?? set.fallback;
  const name = t(`${set.prefix}.${mode}`, { defaultValue: mode });
  const ready = state.model.process === "running";
  const blocked = state.model.bypassBlocked !== undefined;
  const [open, setOpen] = useState(false);
  const pick = async (next: string) => {
    if (next === mode || (next === bypass && blocked)) return;
    if (next === bypass && !bypassConfirmed.has(controller.key)) {
      const ok = await showConfirmDialog({
        title: label("bypass_confirm_title"),
        description: label("bypass_confirm_body"),
        confirmLabel: label("bypass_confirm"),
        variant: "destructive",
      });
      if (!ok) return;
      bypassConfirmed.add(controller.key);
    }
    controller.setPermissionMode(next).catch((err: Error) => showError(err));
  };
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const next = all[Number(e.key) - 1];
      if (!next || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      void pickRef.current(next);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, all]);
  if (state.model.permissionMode === undefined && !ready) return null;
  return (
    <DropdownMenuRoot open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger>
        <button
          type="button"
          className={cn(
            COMPOSER_CHIP_CLASS,
            MODE_TINT[mode],
            mode === bypass && "text-destructive hover:text-destructive",
            truncate && "min-w-0 shrink",
          )}
          disabled={!ready}
          title={`${t("chat.mode.aria")} · ${name}`}
          aria-label={t("chat.mode.aria")}
        >
          <span className="min-w-0 truncate">{name}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side}>
        <DropdownMenuLabel>{t("chat.mode.label")}</DropdownMenuLabel>
        {safe.map((m, i) => (
          <DropdownMenuItem key={m} onSelect={() => void pick(m)}>
            <span className="flex flex-col">
              <span className={cn(m === mode && "font-medium", MODE_TINT[m])}>{label(m)}</span>
              <span className="text-app-micro text-muted-foreground">{label(`${m}_hint`)}</span>
            </span>
            <DropdownMenuShortcut>{i + 1}</DropdownMenuShortcut>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={blocked} onSelect={() => void pick(bypass)}>
          <span className="flex flex-col" title={state.model.bypassBlocked}>
            <span className={cn("text-destructive", mode === bypass && "font-medium")}>
              {label(bypass)}
            </span>
            <span className="text-app-micro text-muted-foreground">
              {blocked ? t("chat.mode.bypass_blocked") : label(`${bypass}_hint`)}
            </span>
          </span>
          <DropdownMenuShortcut>{all.length}</DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

export function composerKeys(): {
  send: string;
  newLine: string;
  queueKey: string;
  nowKey: string;
} {
  return isMac()
    ? { send: "↩", newLine: "⇧↩", queueKey: "⌘⇧↩", nowKey: "⌘↩" }
    : { send: "Enter", newLine: "Shift+Enter", queueKey: "Ctrl+Shift+Enter", nowKey: "Ctrl+Enter" };
}

export function composerHint(t: TFunction, running: boolean, program: ChatAgent): string {
  return t(running ? "chat.composer.hint_running" : "chat.composer.hint", {
    ...composerKeys(),
    ...(program === "claude" ? {} : { context: program }),
  });
}

function shortModelName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "") || name;
}

export function ModelChip({
  controller,
  state,
  picker,
  short,
  onMenu,
}: ChipProps & {
  picker: ReturnType<typeof modelPickerOf>;
  short: boolean;
  onMenu: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { current, options } = picker;
  const label = picker.label ?? t("chat.model.default");
  const ready = state.model.process === "running" && picker.models.length > 0;
  const [open, setOpen] = useRevealedMenu(
    controller,
    state,
    "model",
    ready ? null : t("chat.reveal.not_ready"),
    onMenu,
  );
  if (picker.label === undefined && state.model.process !== "running") return null;
  return (
    <DropdownMenuRoot open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger>
        <button
          type="button"
          className={COMPOSER_CHIP_CLASS}
          disabled={!ready}
          title={`${t("chat.model.aria")} · ${label}`}
          aria-label={t("chat.model.aria")}
        >
          {short ? shortModelName(label) : label}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top">
        <DropdownMenuLabel>{t("chat.model.label")}</DropdownMenuLabel>
        {options.map(({ model, label, detail }) => (
          <DropdownMenuItem
            key={model.value}
            onSelect={() => controller.setModel(model.value).catch((err: Error) => showError(err))}
          >
            <span className={cn(model === current && "font-medium")}>{label}</span>
            {detail && (
              <span className="ml-4 max-w-64 truncate text-app-micro text-muted-foreground">
                {detail}
              </span>
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

export function EffortChip({
  controller,
  state,
  levels,
  onMenu,
}: ChipProps & { levels: readonly string[]; onMenu: (open: boolean) => void }) {
  const { t } = useTranslation();
  const supported = controller.supports("apply_flag_settings");
  const note = t("chat.panel.needs_version", { version: firstVersionOf("apply_flag_settings") });
  const [open, setOpen] = useRevealedMenu(
    controller,
    state,
    "effort",
    levels.length === 0
      ? t("chat.effort.none")
      : !supported
        ? note
        : state.model.process !== "running"
          ? t("chat.reveal.not_ready")
          : null,
    onMenu,
  );
  if (levels.length === 0) return null;
  const effort = state.model.effort;
  if (!supported) {
    return (
      <button
        type="button"
        className={COMPOSER_CHIP_CLASS}
        disabled
        title={`${t("chat.effort.aria")} · ${note}`}
      >
        {effort ?? t("chat.effort.unset")}
      </button>
    );
  }
  return (
    <DropdownMenuRoot open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger>
        <button
          type="button"
          className={COMPOSER_CHIP_CLASS}
          disabled={state.model.process !== "running"}
          title={t("chat.effort.aria")}
          aria-label={t("chat.effort.aria")}
        >
          {effort ?? t("chat.effort.unset")}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top">
        <DropdownMenuLabel>{t("chat.effort.label")}</DropdownMenuLabel>
        {levels.map((level) => (
          <DropdownMenuItem
            key={level}
            onSelect={() => controller.setEffort(level).catch((err: Error) => showError(err))}
          >
            <span className={cn(level === effort && "font-medium")}>{level}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

export const FIT = {
  SHORT_MODEL: 1,
  NO_KEYCAP: 2,
  NO_EFFORT: 3,
  NO_MODEL: 4,
  TRUNCATE_MODE: 5,
  NO_MODE: 6,
  NO_INSTRUCTIONS: 7,
  NO_MIC: 8,
  NO_ADD: 9,
  WRAP: 10,
} as const;
