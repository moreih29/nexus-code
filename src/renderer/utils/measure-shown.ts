import { measureElement, type Virtualizer } from "@tanstack/react-virtual";

export function measureShown<V extends Element>(
  node: Element,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<V, Element>,
): number {
  if (instance.scrollElement?.clientWidth === 0) {
    const index = instance.indexFromElement(node);
    return instance.measurementsCache[index]?.size ?? instance.options.estimateSize(index);
  }
  return measureElement(node, entry, instance);
}
