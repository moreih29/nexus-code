import { useEffect, useRef } from "react";
import { readScrollPlace, restoreScrollPlace, type ScrollPlace } from "../../../utils/scroll-place";

interface Scrolled {
  readonly views: Set<Element>;
  places: readonly ScrollPlace[];
}

const portalTargets = new WeakMap<Element, Scrolled>();

function createPortalTarget(): HTMLDivElement {
  const el = document.createElement("div");
  el.style.position = "absolute";
  el.style.inset = "0";
  el.style.isolation = "isolate";
  const scrolled: Scrolled = { views: new Set(), places: [] };
  portalTargets.set(el, scrolled);
  el.addEventListener(
    "scroll",
    (event) => {
      scrolled.views.add(event.target as Element);
    },
    { capture: true, passive: true },
  );
  return el;
}

function keepPlaces(node: HTMLElement): void {
  const scrolled = portalTargets.get(node);
  if (!scrolled || node.clientHeight === 0) return;
  for (const view of scrolled.views) if (!node.contains(view)) scrolled.views.delete(view);
  scrolled.places = [...scrolled.views].flatMap((view) => readScrollPlace(view) ?? []);
}

function returnToPlaces(node: HTMLElement): void {
  const scrolled = portalTargets.get(node);
  if (!scrolled || node.clientHeight === 0) return;
  for (const place of scrolled.places) restoreScrollPlace(place);
  scrolled.places = [];
}

export function usePortalPlace(parent: HTMLElement | null): HTMLElement {
  const ref = useRef<HTMLElement | null>(null);
  ref.current ??= createPortalTarget();
  const target = ref.current;
  useEffect(() => {
    if (parent?.isConnected && target.parentElement !== parent) movePortalTarget(parent, target);
  }, [parent, target]);
  useEffect(() => () => target.remove(), [target]);
  return target;
}

export function movePortalTargets(from: HTMLElement, to: HTMLElement): void {
  for (const child of Array.from(from.children)) {
    if (portalTargets.has(child)) movePortalTarget(to, child as HTMLElement);
  }
}

function movePortalTarget(parent: HTMLElement, node: HTMLElement): void {
  keepPlaces(node);
  insert(parent, node);
  returnToPlaces(node);
}

function insert(parent: HTMLElement, node: HTMLElement): void {
  const movable = parent as HTMLElement & {
    moveBefore?: (node: Node, child: Node | null) => void;
  };
  if (node.isConnected && parent.isConnected && typeof movable.moveBefore === "function") {
    try {
      movable.moveBefore(node, null);
      redrawMediaControls(node);
      return;
    } catch {}
  }
  parent.appendChild(node);
}

function redrawMediaControls(node: HTMLElement): void {
  for (const media of node.querySelectorAll<HTMLMediaElement>("audio[controls], video[controls]")) {
    media.controls = false;
    media.controls = true;
  }
}
