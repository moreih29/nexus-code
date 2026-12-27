const TOAST_GAP_PX = 8;
const MIN_VIEW_HEIGHT_PX = 120;

type Edges = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

export function toastClearance(area: Edges, toasts: Edges | null): number {
  if (toasts === null) return 0;
  const across = toasts.left < area.right && toasts.right > area.left;
  const down = toasts.top < area.bottom && toasts.bottom > area.top;
  if (!across || !down) return 0;
  const clearance = Math.ceil(area.bottom - toasts.top) + TOAST_GAP_PX;
  return area.bottom - area.top - clearance < MIN_VIEW_HEIGHT_PX ? 0 : clearance;
}

export function keepViewsClearOfToasts(slots: Iterable<Element>, toasts: Element | null): void {
  const covered = toasts?.getBoundingClientRect() ?? null;
  for (const slot of slots) {
    const area = slot.parentElement?.getBoundingClientRect();
    if (!area) continue;
    const clearance = toastClearance(area, covered);
    const bottom = clearance === 0 ? "" : `${clearance}px`;
    const { style } = slot as HTMLElement;
    if (style.bottom !== bottom) style.bottom = bottom;
  }
}
