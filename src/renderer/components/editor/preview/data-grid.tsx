import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef } from "react";
import { displayWidth } from "../../../services/editor/preview/delimited";
import { MAX_FIND_MATCHES } from "../../../services/find/dom-finder";
import { findMatches } from "../../../services/find/find-matches";
import { cn } from "../../../utils/cn";
import { type FindMark, MarkedLine } from "../../find/find-scope";
import { revealCurrentMark, useCurrentMatch, useRowFinder } from "../../find/use-row-finder";
import { gridTemplate } from "./grid-template";

const ROW_PX = 24;

export interface GridField {
  readonly text: string;
  readonly end?: boolean;
}

interface DataGridProps {
  header: readonly string[];
  rowCount: number;
  rowAt: (index: number) => readonly (GridField | undefined)[] | undefined;
  widths: readonly number[];
  centerHeader?: boolean;
}

interface GridMatch {
  readonly row: number;
  readonly column: number;
  readonly start: number;
  readonly end: number;
}

function lineOf(text: string): string {
  return text.replace(/\r?\n/g, " ↵ ");
}

function gridMatches(
  rowCount: number,
  rowAt: DataGridProps["rowAt"],
  columns: number,
  query: string,
  caseSensitive: boolean,
): GridMatch[] {
  const matches: GridMatch[] = [];
  for (let row = 0; row < rowCount; row++) {
    const fields = rowAt(row);
    if (!fields) continue;
    for (let column = 0; column < columns; column++) {
      const text = fields[column]?.text;
      if (!text) continue;
      const left = MAX_FIND_MATCHES - matches.length;
      const found = findMatches(lineOf(text), query, caseSensitive, left);
      for (let i = 0; i < found.length; i += 2) {
        matches.push({ row, column, start: found[i] as number, end: found[i + 1] as number });
      }
      if (matches.length >= MAX_FIND_MATCHES) return matches;
    }
  }
  return matches;
}

export function DataGrid({ header, rowCount, rowAt, widths, centerHeader }: DataGridProps) {
  const columns = useMemo(
    () => Array.from({ length: widths.length }, (_, column) => column),
    [widths.length],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const template = gridTemplate(rowCount, widths);

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: 20,
  });

  const finder = useRowFinder();
  const { find, current, reveal } = finder;
  const matches = useMemo(
    () => (find ? gridMatches(rowCount, rowAt, widths.length, find.query, find.caseSensitive) : []),
    [find, rowCount, rowAt, widths.length],
  );
  const currentMatch = useCurrentMatch(finder, matches, () =>
    Math.floor((scrollRef.current?.scrollTop ?? 0) / ROW_PX),
  );

  useEffect(() => {
    if (!currentMatch || !reveal.current) return;
    reveal.current = false;
    virtualizer.scrollToIndex(currentMatch.row, { align: "center" });
    return revealCurrentMark(
      scrollRef.current,
      (mark) => (mark.closest("tr")?.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0,
    );
  }, [currentMatch, virtualizer, reveal]);

  const marks = useMemo(() => {
    const byField = new Map<string, FindMark[]>();
    matches.forEach((match, index) => {
      const key = `${match.row}:${match.column}`;
      const list = byField.get(key) ?? [];
      list.push({ start: match.start, end: match.end, current: index === current });
      byField.set(key, list);
    });
    return byField;
  }, [matches, current]);

  return (
    <div
      ref={scrollRef}
      className="app-scrollbar flex-1 min-h-0 overflow-auto font-mono text-app-ui-sm"
    >
      <table
        className="block w-max min-w-full border-collapse"
        aria-rowcount={rowCount + 1}
        aria-colcount={widths.length}
      >
        <thead className="sticky top-0 z-20 block">
          <tr
            aria-rowindex={1}
            className="grid border-b border-border bg-[var(--surface-island-bg)] font-semibold"
            style={{ gridTemplateColumns: template, height: ROW_PX }}
          >
            <th className="sticky left-0 z-10 bg-[var(--surface-island-bg)]" />
            {columns.map((column) => (
              <Field
                key={column}
                field={{ text: header[column] ?? "" }}
                Cell="th"
                width={widths[column] ?? 0}
                center={centerHeader}
              />
            ))}
          </tr>
        </thead>
        <tbody className="relative block" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rowAt(item.index);
            return (
              <tr
                key={item.key}
                aria-rowindex={item.index + 2}
                className="absolute left-0 grid w-full border-b border-border/50"
                style={{
                  gridTemplateColumns: template,
                  height: ROW_PX,
                  transform: `translateY(${item.start}px)`,
                }}
              >
                <td className="sticky left-0 z-10 px-1 leading-6 text-right text-muted-foreground bg-[var(--surface-backdrop-bg)] select-none">
                  {item.index + 1}
                </td>
                {columns.map((column) => (
                  <Field
                    key={column}
                    field={row?.[column]}
                    Cell="td"
                    width={widths[column] ?? 0}
                    marks={marks.get(`${item.index}:${column}`)}
                  />
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Field({
  field,
  Cell,
  width,
  center,
  marks,
}: {
  field: GridField | undefined;
  Cell: "th" | "td";
  width: number;
  center?: boolean;
  marks?: readonly FindMark[];
}) {
  const text = field?.text ?? "";
  const line = lineOf(text);
  return (
    <Cell
      className={cn(
        "truncate px-2 leading-6 border-l border-border/50",
        center ? "text-center" : field?.end ? "text-right" : "text-left",
      )}
      title={displayWidth(line) > width ? text : undefined}
    >
      {marks ? <MarkedLine line={line} marks={marks} /> : line}
    </Cell>
  );
}
