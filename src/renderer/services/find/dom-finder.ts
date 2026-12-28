import type { FindHighlights } from "./find-highlights";

export const MAX_FIND_MATCHES = 10000;

export const FIND_COLORS = {
  match: "rgba(255, 210, 0, 0.4)",
  current: "rgba(255, 140, 0, 0.85)",
} as const;

export interface Finder {
  search(query: string, caseSensitive: boolean): void;
  move(direction: 1 | -1): void;
  clear(): void;
  readonly barTop?: number;
}

export function createDomFinder(
  getRoot: () => Node | null,
  findMatches: (text: string, query: string, caseSensitive: boolean, limit: number) => number[],
  limit: number,
  highlights: FindHighlights,
  report: (total: number, current: number) => void,
  newestFirst = false,
): Finder {
  const BLOCK =
    /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|CAPTION|DD|DETAILS|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|IMG|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL)$/i;
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|IFRAME|OBJECT|TEXTAREA|SELECT)$/i;
  let ranges: Range[] = [];
  let current = -1;
  let query = "";
  let caseSensitive = false;
  let observer: MutationObserver | null = null;
  let observed = new Set<Node>();
  let again: ReturnType<typeof setTimeout> | undefined;

  function read(root: Node): { text: string; nodes: Text[]; starts: number[]; scopes: Node[] } {
    const nodes: Text[] = [];
    const starts: number[] = [];
    const scopes: Node[] = [root];
    const shown = new Map<Element, boolean>();
    let text = "";
    let broken = true;
    const visible = (el: Element | null): boolean => {
      if (!el) return true;
      let seen = shown.get(el);
      if (seen === undefined) {
        seen =
          typeof el.checkVisibility === "function"
            ? el.checkVisibility({ visibilityProperty: true })
            : true;
        shown.set(el, seen);
      }
      return seen;
    };
    const walk = (parent: Node): void => {
      for (let child = parent.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
          const node = child as Text;
          if (!node.data || !visible(node.parentElement)) continue;
          starts.push(text.length);
          nodes.push(node);
          text += node.data;
          broken = false;
        } else if (child.nodeType === 1) {
          const el = child as Element;
          if (SKIP.test(el.tagName)) continue;
          const block = BLOCK.test(el.tagName);
          if (block && !broken) {
            text += "\u0000";
            broken = true;
          }
          if (el.shadowRoot) {
            highlights.adopt(el.shadowRoot);
            scopes.push(el.shadowRoot);
            walk(el.shadowRoot);
          }
          walk(el);
          if (block && !broken) {
            text += "\u0000";
            broken = true;
          }
        }
      }
    };
    walk(root);
    return { text, nodes, starts, scopes };
  }

  function locate(nodes: Text[], starts: number[], at: number, end: boolean): [Text, number] {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      const start = starts[mid] as number;
      if (start < at || (!end && start === at)) low = mid;
      else high = mid - 1;
    }
    const node = nodes[low] as Text;
    return [node, Math.min(node.data.length, at - (starts[low] as number))];
  }

  function paint(): void {
    highlights.show(ranges, ranges[current]);
  }

  function reveal(range: Range): void {
    let el: Element | null = range.startContainer.parentElement;
    while (el) {
      const doc = el.ownerDocument;
      const style = doc.defaultView?.getComputedStyle(el);
      const page = el === doc.scrollingElement;
      const scrollsY =
        page || (/(auto|scroll)/.test(style?.overflowY ?? "") && el.scrollHeight > el.clientHeight);
      const scrollsX =
        page || (/(auto|scroll)/.test(style?.overflowX ?? "") && el.scrollWidth > el.clientWidth);
      if (scrollsY || scrollsX) {
        const box = page
          ? {
              top: 0,
              left: 0,
              bottom: doc.defaultView?.innerHeight ?? 0,
              right: doc.defaultView?.innerWidth ?? 0,
            }
          : el.getBoundingClientRect();
        const at = range.getBoundingClientRect();
        if (scrollsY && (at.top < box.top || at.bottom > box.bottom)) {
          el.scrollTop += at.top - box.top - (box.bottom - box.top - at.height) / 2;
        }
        if (scrollsX && (at.left < box.left || at.right > box.right)) {
          el.scrollLeft += at.left - box.left - (box.right - box.left - at.width) / 2;
        }
      }
      const parent: Element | null = el.parentElement;
      el = parent ?? ((el.getRootNode() as ShadowRoot).host || null);
    }
  }

  function watch(scopes: Node[]): void {
    const next = new Set(scopes);
    const same = next.size === observed.size && scopes.every((scope) => observed.has(scope));
    if (same && observer) return;
    observer?.disconnect();
    observed = next;
    observer = new MutationObserver(() => {
      clearTimeout(again);
      again = setTimeout(() => run(false), 200);
    });
    for (const scope of scopes) {
      observer.observe(scope, { childList: true, subtree: true, characterData: true });
    }
  }

  function placeOf(before: Range): number {
    let low = 0;
    let high = ranges.length - 1;
    try {
      while (low < high) {
        const mid = (low + high) >> 1;
        const range = ranges[mid] as Range;
        if (range.compareBoundaryPoints(range.START_TO_START, before) < 0) low = mid + 1;
        else high = mid;
      }
      return low;
    } catch {
      const { top } = before.getBoundingClientRect();
      return Math.max(
        0,
        ranges.findIndex((range) => range.getBoundingClientRect().top >= top - 1),
      );
    }
  }

  function run(fresh: boolean): void {
    const root = getRoot();
    const before = ranges[current];
    ranges = [];
    current = -1;
    if (!root || !query.trim()) {
      paint();
      report(0, 0);
      return;
    }
    const doc = root.ownerDocument ?? (root as Document);
    highlights.adopt(doc);
    const { text, nodes, starts, scopes } = read(root);
    watch(scopes);
    const found = newestFirst
      ? findMatches(text, query, caseSensitive, Number.POSITIVE_INFINITY).slice(-limit * 2)
      : findMatches(text, query, caseSensitive, limit);
    for (let i = 0; i < found.length; i += 2) {
      const range = doc.createRange();
      const [startNode, startOffset] = locate(nodes, starts, found[i] as number, false);
      const [endNode, endOffset] = locate(nodes, starts, found[i + 1] as number, true);
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
      ranges.push(range);
    }
    if (ranges.length > 0) {
      if (newestFirst && (fresh || !before)) {
        const bottom = (root as Element).getBoundingClientRect().bottom;
        current = ranges.findLastIndex((range) => range.getBoundingClientRect().top < bottom);
        if (current === -1) current = 0;
      } else if (fresh) {
        const top =
          root.nodeType === 1
            ? (root as Element).getBoundingClientRect().top
            : Number.NEGATIVE_INFINITY;
        current = ranges.findIndex((range) => range.getBoundingClientRect().bottom > top);
        if (current === -1) current = 0;
      } else {
        current = before ? placeOf(before) : 0;
      }
    }
    paint();
    const focused = ranges[current];
    if (focused && (fresh || (newestFirst && !before))) reveal(focused);
    report(ranges.length, current + 1);
  }

  return {
    search(nextQuery: string, nextCaseSensitive: boolean): void {
      query = nextQuery;
      caseSensitive = nextCaseSensitive;
      clearTimeout(again);
      run(true);
    },
    move(direction: 1 | -1): void {
      if (ranges.length === 0) return;
      current = (current + direction + ranges.length) % ranges.length;
      paint();
      const focused = ranges[current];
      if (focused) reveal(focused);
      report(ranges.length, current + 1);
    },
    clear(): void {
      query = "";
      clearTimeout(again);
      observer?.disconnect();
      observer = null;
      observed = new Set();
      ranges = [];
      current = -1;
      paint();
    },
  };
}
