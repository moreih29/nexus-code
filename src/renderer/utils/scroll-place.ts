interface TextAt {
  readonly node: Node;
  readonly offset: number;
}

type Anchor =
  | { readonly kind: "end" }
  | { readonly kind: "block"; readonly block: Element; readonly above: number }
  | { readonly kind: "text"; readonly at: TextAt; readonly above: number }
  | { readonly kind: "offset" };

export interface ScrollPlace {
  readonly view: Element;
  readonly top: number;
  readonly left: number;
  readonly anchor: Anchor;
}

const END_SLACK_PX = 2;

function blockAt(view: Element, top: number): Element | null {
  let at: Element | null = null;
  let within = view;
  for (;;) {
    const next = firstReaching(within, top);
    if (!next) return at;
    if (next.getBoundingClientRect().height > 0) at = next;
    within = next;
  }
}

function firstReaching(parent: Element, top: number): Element | null {
  for (const child of Array.from((parent.shadowRoot ?? parent).children)) {
    const { display } = getComputedStyle(child);
    if (display === "contents") {
      const inside = firstReaching(child, top);
      if (inside) return inside;
      continue;
    }
    if (display.startsWith("inline")) continue;
    const box = child.getBoundingClientRect();
    if (box.height > 0 && box.bottom > top) return child;
  }
  return null;
}

function textAt(view: Element, box: DOMRect): TextAt | null {
  const caret = document.caretRangeFromPoint?.(box.left + view.clientWidth / 2, box.top + 1);
  const node = caret?.startContainer;
  if (!node || !view.contains(node) || node.nodeType !== Node.TEXT_NODE) return null;
  const length = node.textContent?.length ?? 0;
  return length === 0 ? null : { node, offset: Math.min(caret.startOffset, length - 1) };
}

function topOfText({ node, offset }: TextAt): number | null {
  if (offset >= (node.textContent?.length ?? 0)) return null;
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, offset + 1);
  return range.getBoundingClientRect().top;
}

export function readScrollPlace(view: Element): ScrollPlace | null {
  if (view.clientHeight === 0 || view.clientWidth === 0) return null;
  const { scrollTop: top, scrollLeft: left } = view;
  const place = { view, top, left };
  if (top <= 0) return { ...place, anchor: { kind: "offset" } };
  if (view.scrollHeight - top - view.clientHeight <= END_SLACK_PX) {
    return { ...place, anchor: { kind: "end" } };
  }
  const viewBox = view.getBoundingClientRect();
  const viewTop = viewBox.top;
  const block = blockAt(view, viewTop);
  if (!block) {
    const at = textAt(view, viewBox);
    const textTop = at && topOfText(at);
    if (!at || textTop === null) return { ...place, anchor: { kind: "offset" } };
    return { ...place, anchor: { kind: "text", at, above: viewTop - textTop } };
  }
  const box = block.getBoundingClientRect();
  const passed = viewTop - box.top;
  const above = passed > 0 ? passed / box.height : passed;
  return { ...place, anchor: { kind: "block", block, above } };
}

export interface PlaceKeeper {
  change(apply: () => void): void;
  stop(): void;
}

export function keepScrollPlace(view: Element): PlaceKeeper {
  let width = view.clientWidth;
  let place = readScrollPlace(view);
  const read = () => {
    if (view.clientWidth === width) place = readScrollPlace(view) ?? place;
  };
  view.addEventListener("scroll", read, { passive: true });
  return {
    change(apply) {
      apply();
      width = view.clientWidth;
      if (place) restoreScrollPlace(place);
      place = readScrollPlace(view) ?? place;
    },
    stop: () => view.removeEventListener("scroll", read),
  };
}

export function restoreScrollPlace({ view, top, left, anchor }: ScrollPlace): void {
  if (!view.isConnected || view.clientHeight === 0) return;
  view.scrollLeft = left;
  if (anchor.kind === "end") {
    view.scrollTop = view.scrollHeight;
    return;
  }
  view.scrollTop = top;
  if (anchor.kind === "text") {
    const textTop = view.contains(anchor.at.node) ? topOfText(anchor.at) : null;
    if (textTop === null) return;
    view.scrollTop += textTop + anchor.above - view.getBoundingClientRect().top;
    return;
  }
  if (anchor.kind !== "block" || !anchor.block.isConnected) return;
  const box = anchor.block.getBoundingClientRect();
  const passed = anchor.above > 0 ? anchor.above * box.height : anchor.above;
  view.scrollTop += box.top + passed - view.getBoundingClientRect().top;
}
