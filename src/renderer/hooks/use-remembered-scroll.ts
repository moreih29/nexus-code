import { type RefObject, useLayoutEffect } from "react";

const SETTLE_MS = 2000;
const TAKEN_OVER_BY = ["wheel", "pointerdown", "keydown"] as const;

const remembered = new Map<string, Map<string, number>>();

function pathOf(root: Element, el: Element): string {
  const path: number[] = [];
  for (let at: Element | null = el; at && at !== root; at = at.parentElement) {
    let index = 0;
    for (let prev = at.previousElementSibling; prev; prev = prev.previousElementSibling) index += 1;
    path.unshift(index);
  }
  return path.join("/");
}

function elementAt(root: Element, path: string): HTMLElement | null {
  let el: Element | null = root;
  for (const index of path.split("/")) {
    el = el?.firstElementChild ?? null;
    for (let left = Number(index); left > 0; left -= 1) el = el?.nextElementSibling ?? null;
  }
  return el as HTMLElement | null;
}

export function useRememberedScroll(ref: RefObject<HTMLElement | null>, id: string | null): void {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || id === null) return;
    const tops = remembered.get(id) ?? new Map<string, number>();
    remembered.set(id, tops);
    const waiting = new Map(Array.from(tops).filter(([, top]) => top > 0));
    const restored = new Set<HTMLElement>();
    const settle = () => {
      for (const [path, top] of waiting) {
        const view = elementAt(root, path);
        if (!view || view.scrollHeight - view.clientHeight < top) continue;
        view.style.overflowAnchor = "none";
        restored.add(view);
        view.scrollTop = top;
        waiting.delete(path);
      }
    };
    const observer = new MutationObserver(settle);
    const stop = () => {
      waiting.clear();
      for (const view of restored) view.style.overflowAnchor = "";
      observer.disconnect();
      clearTimeout(timer);
      for (const type of TAKEN_OVER_BY) root.removeEventListener(type, stop, true);
    };
    const timer = setTimeout(stop, SETTLE_MS);
    for (const type of TAKEN_OVER_BY) root.addEventListener(type, stop, true);
    observer.observe(root, { childList: true, subtree: true, attributeFilter: ["style"] });
    settle();
    const onScroll = (event: Event) => {
      const view = event.target as Element;
      const path = pathOf(root, view);
      if (!waiting.has(path)) tops.set(path, view.scrollTop);
    };
    root.addEventListener("scroll", onScroll, true);
    return () => {
      stop();
      root.removeEventListener("scroll", onScroll, true);
    };
  }, [ref, id]);
}
