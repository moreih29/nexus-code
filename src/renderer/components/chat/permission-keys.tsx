import { ArrowLeft } from "lucide-react";
import { type KeyboardEvent, type RefObject, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { PermissionAnswer } from "../../services/chat/controller/support";
import type { PermissionRequest } from "../../services/chat/model";
import { isImeComposing } from "../../utils/ime";
import { Button } from "../ui/button";

export interface FormProps {
  request: PermissionRequest;
  onAnswer: (request: PermissionRequest, answer: PermissionAnswer) => void;
}

function chatTabOf(el: Element): Element | null {
  return el.closest(
    '[data-testid="claude-tab"], [data-testid="codex-tab"], [data-testid="remote-chat"]',
  );
}

function isEmptyField(el: Element): boolean {
  return (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.value === "";
}

function composerOf(tab: Element | null): HTMLTextAreaElement | null {
  return tab?.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"] textarea') ?? null;
}

export function focusChatTab(tab: Element | null): void {
  const card = tab?.querySelector<HTMLElement>('[data-testid="chat-permission"] [tabindex="-1"]');
  if (card) takeKeys(card, tab);
  else composerOf(tab)?.focus({ preventScroll: true });
}

export function giveKeys(card: HTMLElement | null): void {
  if (card) takeKeys(card, chatTabOf(card));
}

const passing = new WeakMap<HTMLTextAreaElement, { card: Element; stop: () => void }>();

function takeKeys(card: HTMLElement, tab: Element | null): void {
  const box = composerOf(tab);
  if (!box || box.value !== "") {
    card.focus({ preventScroll: true });
    return;
  }
  passing.get(box)?.stop();
  const pass = (event: globalThis.KeyboardEvent) => {
    if (box.value !== "" || !card.isConnected) {
      stop();
      return;
    }
    if (isImeComposing(event)) return;
    const passed = new KeyboardEvent("keydown", {
      key: event.key,
      code: event.code,
      location: event.location,
      repeat: event.repeat,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      bubbles: true,
      cancelable: true,
    });
    card.dispatchEvent(passed);
    if (passed.defaultPrevented) event.preventDefault();
  };
  const stop = () => {
    box.removeEventListener("keydown", pass);
    box.removeEventListener("input", stop);
    box.removeEventListener("blur", stop);
    delete box.dataset.cardKeys;
    if (passing.get(box)?.stop === stop) passing.delete(box);
  };
  box.addEventListener("keydown", pass);
  box.addEventListener("input", stop);
  box.addEventListener("blur", stop);
  box.dataset.cardKeys = "";
  passing.set(box, { card, stop });
  box.focus({ preventScroll: true });
}

function onScreen(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && el.checkVisibility({ visibilityProperty: true });
}

export function useTakeKeyboard(ref: RefObject<HTMLElement | null>, requestId: string): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || !requestId) return;
    const tab = chatTabOf(el);
    const active = document.activeElement;
    const idle =
      active === null ||
      active === document.body ||
      (tab?.contains(active) === true && isEmptyField(active));
    if (idle && onScreen(el)) takeKeys(el, tab);
    return () => {
      const box = composerOf(tab);
      const held = box ? passing.get(box) : undefined;
      if (held?.card === el) held.stop();
      const now = document.activeElement;
      if ((now === null || now === document.body || el.contains(now)) && onScreen(box)) box.focus();
    };
  }, [ref, requestId]);
}

export function passToComposer(event: KeyboardEvent, card: Element): void {
  if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
  composerOf(chatTabOf(card))?.focus();
}

export function reasonKeys(event: KeyboardEvent, send: () => void, back: () => void): void {
  if (isImeComposing(event)) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    back();
  } else if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    send();
  }
}

export function BackButton({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      onClick={onBack}
      tooltip={t("chat.permission.back")}
      shortcut="Esc"
    >
      <ArrowLeft className="size-4" />
    </Button>
  );
}

export const REASON_CLASS =
  "app-scrollbar w-full resize-none rounded-(--radius-control) border border-border bg-background px-2 py-1.5 text-app-ui-sm outline-none focus:border-ring";
