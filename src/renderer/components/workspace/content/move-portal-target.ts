import { readScrollPlace, restoreScrollPlace, type ScrollPlace } from "../../../utils/scroll-place";

interface Scrolled {
  readonly views: Set<Element>;
  places: readonly ScrollPlace[] | null;
}

const portalTargets = new WeakMap<Element, Scrolled>();

export function createPortalTarget(): HTMLDivElement {
  const el = document.createElement("div");
  el.style.position = "absolute";
  el.style.inset = "0";
  el.style.isolation = "isolate";
  const scrolled: Scrolled = { views: new Set(), places: null };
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

export function keepPlaces(node: HTMLElement): void {
  const scrolled = portalTargets.get(node);
  if (!scrolled || scrolled.places || node.clientHeight === 0) return;
  for (const view of scrolled.views) if (!node.contains(view)) scrolled.views.delete(view);
  scrolled.places = [...scrolled.views].flatMap((view) => readScrollPlace(view) ?? []);
}

export function forgetPlaces(node: HTMLElement): void {
  const scrolled = portalTargets.get(node);
  if (scrolled && node.clientHeight > 0) scrolled.places = null;
}

function returnToPlaces(node: HTMLElement): void {
  const scrolled = portalTargets.get(node);
  if (!scrolled?.places || node.clientHeight === 0) return;
  for (const place of scrolled.places) restoreScrollPlace(place);
  scrolled.places = null;
}

export function movePortalTargets(from: HTMLElement, to: HTMLElement): void {
  for (const child of Array.from(from.children)) {
    if (portalTargets.has(child)) movePortalTarget(to, child as HTMLElement);
  }
}

export function movePortalTarget(parent: HTMLElement, node: HTMLElement): void {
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
