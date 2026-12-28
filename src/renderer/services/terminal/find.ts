import { type DomFinder, FIND_COLORS } from "../editor/preview/find/dom-finder";
import { createFindHighlights, type FindHighlights } from "../editor/preview/find/find-highlights";
import { findMatches } from "../editor/preview/find/find-matches";
import { type RowsText, rowAt, rowsText } from "./buffer-rows";
import type { Disposable, TerminalLike } from "./controller-types";
import { cursorRow } from "./keep-cursor";

const AGAIN_MS = 250;

export function matchFrom(found: readonly number[], offset: number): number {
  let low = 0;
  let high = found.length / 2;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((found[mid * 2 + 1] as number) > offset) high = mid;
    else low = mid + 1;
  }
  return low;
}

export function rangeIn(row: Node, from: number, to: number): Range | null {
  const doc = row.ownerDocument;
  if (!doc) return null;
  const range = doc.createRange();
  const texts = doc.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let at = 0;
  let started = false;
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    const end = at + node.data.length;
    if (!started && from < end) {
      range.setStart(node, from - at);
      started = true;
    }
    if (started) range.setEnd(node, Math.min(to, end) - at);
    if (to <= end) break;
    at = end;
  }
  return started ? range : null;
}

let finders = 0;

export function createTerminalFinder(
  terminal: () => TerminalLike | null,
  report: (total: number, current: number) => void,
): DomFinder {
  const name = `nexus-terminal-find-${++finders}`;
  let highlights: FindHighlights | null = null;
  let query = "";
  let caseSensitive = false;
  let rows: RowsText = { text: "", starts: [0] };
  let found: number[] = [];
  let current = -1;
  let mark: { marker: ReturnType<TerminalLike["registerMarker"]>; line: number } | null = null;
  let place: {
    marker: ReturnType<TerminalLike["registerMarker"]>;
    row: number;
    offset: number;
  } | null = null;
  let cols = 0;
  let rewrapped = false;
  let watching: { term: TerminalLike; stop: Disposable[] } | null = null;
  let again: ReturnType<typeof setTimeout> | undefined;

  function shift(): number {
    return mark && mark.marker.line >= 0 ? mark.marker.line - mark.line : 0;
  }

  function paint(): void {
    const term = watching?.term;
    const shown = term?.element?.querySelector(".xterm-rows");
    if (!term || !shown || !highlights) return;
    if (rewrapped) {
      highlights.show([], undefined);
      return;
    }
    const ranges: Range[] = [];
    let focused: Range | undefined;
    const first = (term.buffer.active.viewportY ?? 0) - shift();
    for (const [i, row] of Array.from(shown.children).entries()) {
      const from = rows.starts[first + i];
      const to = rows.starts[first + i + 1];
      if (from === undefined || to === undefined) continue;
      for (let n = matchFrom(found, from); n * 2 < found.length; n++) {
        const start = found[n * 2] as number;
        if (start >= to) break;
        const end = Math.min(found[n * 2 + 1] as number, to);
        const range = rangeIn(row, Math.max(start, from) - from, end - from);
        if (!range) continue;
        ranges.push(range);
        if (n === current) focused ??= range;
      }
    }
    highlights.show(ranges, focused);
  }

  function reveal(): void {
    const term = watching?.term;
    const start = found[current * 2];
    if (!term || start === undefined) return;
    const row = rowAt(rows.starts, start) + shift();
    const top = term.buffer.active.viewportY ?? 0;
    if (row < top || row >= top + term.rows) term.scrollLines(row - top - (term.rows >> 1));
  }

  function holdPlace(): void {
    place?.marker.dispose();
    place = null;
    const term = watching?.term;
    const start = found[current * 2];
    if (!term || start === undefined) return;
    const buffer = term.buffer.active;
    let row = rowAt(rows.starts, start);
    while (row > 0 && buffer.getLine?.(row + shift())?.isWrapped) row--;
    const marker = term.registerMarker(row + shift() - cursorRow(buffer));
    if (marker) place = { marker, row, offset: start - (rows.starts[row] as number) };
  }

  function forget(): void {
    clearTimeout(again);
    again = undefined;
    mark?.marker.dispose();
    mark = null;
    place?.marker.dispose();
    place = null;
    rewrapped = false;
    rows = { text: "", starts: [0] };
    found = [];
    current = -1;
  }

  function stop(): void {
    for (const one of watching?.stop ?? []) one.dispose();
    watching = null;
    highlights?.show([], undefined);
  }

  function watch(term: TerminalLike): void {
    if (watching?.term === term) return;
    stop();
    const later = () => {
      again ??= setTimeout(() => run(false), AGAIN_MS);
    };
    const shown = term.element?.querySelector(".xterm-rows");
    const drawn = new MutationObserver(paint);
    if (shown) {
      highlights ??= createFindHighlights(name, FIND_COLORS);
      highlights.adopt(shown.ownerDocument);
      drawn.observe(shown, { childList: true, subtree: true, characterData: true });
    }
    watching = {
      term,
      stop: [
        { dispose: () => drawn.disconnect() },
        term.onWriteParsed(later),
        term.onResize?.(() => {
          rewrapped ||= term.cols !== cols;
          paint();
          later();
        }) ?? { dispose: () => {} },
      ],
    };
  }

  function run(fresh: boolean): void {
    const term = terminal();
    const held = place && {
      line: place.marker.line >= 0 ? place.marker.line : Math.max(0, place.row + shift()),
      offset: place.offset,
    };
    forget();
    if (!term || !query.trim()) {
      stop();
      report(0, 0);
      return;
    }
    watch(term);
    cols = term.cols;
    const buffer = term.buffer.active;
    rows = rowsText(buffer);
    found = findMatches(rows.text, query, caseSensitive, Number.POSITIVE_INFINITY);
    const marker = term.registerMarker(0);
    mark = marker ? { marker, line: marker.line } : null;
    const total = found.length / 2;
    if (fresh || !held) {
      const below = (buffer.viewportY ?? 0) + term.rows;
      const end = rows.starts[Math.min(below, rows.starts.length - 1)] as number;
      let next = matchFrom(found, end);
      if (next < total && (found[next * 2] as number) < end) next++;
      current = total === 0 ? -1 : Math.max(0, next - 1);
    } else {
      const at = (rows.starts[held.line] ?? 0) + held.offset;
      current = Math.min(total - 1, matchFrom(found, at));
    }
    holdPlace();
    if (fresh) reveal();
    paint();
    report(total, current + 1);
  }

  return {
    search(nextQuery, nextCaseSensitive) {
      query = nextQuery;
      caseSensitive = nextCaseSensitive;
      run(true);
    },
    move(direction) {
      if (rewrapped) run(false);
      const total = found.length / 2;
      if (total === 0) return;
      current = (current + direction + total) % total;
      holdPlace();
      reveal();
      paint();
      report(total, current + 1);
    },
    clear() {
      query = "";
      forget();
      stop();
    },
  };
}
