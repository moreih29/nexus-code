import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { type FindResult, useFinder } from "./find-scope";

export interface RowFinder {
  readonly find: { readonly query: string; readonly caseSensitive: boolean } | null;
  readonly current: number;
  readonly setCurrent: (next: number | ((at: number) => number)) => void;
  readonly report: RefObject<(result: FindResult) => void>;
  readonly total: RefObject<number>;
  readonly fresh: RefObject<boolean>;
  readonly reveal: RefObject<boolean>;
}

export function useRowFinder(barTop?: number): RowFinder {
  const [find, setFind] = useState<RowFinder["find"]>(null);
  const [current, setCurrent] = useState(-1);
  const report = useRef<(result: FindResult) => void>(() => {});
  const total = useRef(0);
  const fresh = useRef(false);
  const reveal = useRef(false);

  useFinder(
    useCallback(
      (tell: (result: FindResult) => void) => {
        report.current = tell;
        return {
          ...(barTop === undefined ? {} : { barTop }),
          search(query: string, caseSensitive: boolean) {
            fresh.current = true;
            setFind(query.trim() ? { query, caseSensitive } : null);
          },
          move(direction: 1 | -1) {
            const count = total.current;
            if (count === 0) return;
            reveal.current = true;
            setCurrent((at) => (at + direction + count) % count);
          },
          clear() {
            setFind(null);
          },
        };
      },
      [barTop],
    ),
  );

  return { find, current, setCurrent, report, total, fresh, reveal };
}

export function useCurrentMatch<Match extends { readonly row: number }>(
  { current, setCurrent, report, total, fresh, reveal }: RowFinder,
  matches: readonly Match[],
  firstShownRow: () => number,
): Match | undefined {
  total.current = matches.length;
  const firstShown = useRef(firstShownRow);
  firstShown.current = firstShownRow;

  useEffect(() => {
    if (matches.length === 0) {
      setCurrent(-1);
      return;
    }
    if (fresh.current) {
      fresh.current = false;
      reveal.current = true;
      const top = firstShown.current();
      const first = matches.findIndex((match) => match.row >= top);
      setCurrent(first === -1 ? 0 : first);
    } else {
      setCurrent((at) => Math.min(Math.max(at, 0), matches.length - 1));
    }
  }, [matches, setCurrent, fresh, reveal]);

  const match = current >= 0 ? matches[current] : undefined;
  useEffect(() => {
    report.current({ total: matches.length, current: match ? current + 1 : 0 });
  }, [matches.length, current, match, report]);
  return match;
}

export function revealCurrentMark(
  scroller: HTMLElement | null,
  gutterOf: (mark: HTMLElement) => number = () => 0,
): () => void {
  const frame = requestAnimationFrame(() => {
    const mark = scroller?.querySelector<HTMLElement>("[data-find-current]");
    if (!scroller || !mark) return;
    const box = scroller.getBoundingClientRect();
    const at = mark.getBoundingClientRect();
    const gutter = gutterOf(mark);
    if (at.left < box.left + gutter || at.right > box.right) {
      scroller.scrollLeft += at.left - box.left - gutter - (box.width - gutter - at.width) / 2;
    }
  });
  return () => cancelAnimationFrame(frame);
}
