import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ancestorPaths,
  countValues,
  hasChildren,
  type JsonRow,
  JsonSyntaxError,
  type JsonValue,
  labelText,
  parseJson,
  treeMatches,
  valueText,
  visibleRows,
} from "@/services/editor/preview/json-tree";
import { MAX_FIND_MATCHES } from "@/services/find/dom-finder";
import { findMatches } from "@/services/find/find-matches";
import { cn } from "../../../utils/cn";
import { type FindMark, MarkedLine } from "../../find/find-scope";
import { revealCurrentMark, useCurrentMatch, useRowFinder } from "../../find/use-row-finder";
import { IconButton } from "../../ui/icon-button";

const ROW_PX = 22;
const INDENT_PX = 16;
const OPEN_ALL_LIMIT = 5000;
const MAX_TREE_CHARS = 16 * 1024 * 1024;
const MAX_TITLE_CHARS = 2000;
const TOOLBAR_PX = 33;

type Parsed =
  | { kind: "ok"; root: JsonValue; count: number }
  | { kind: "empty" }
  | { kind: "too_large" }
  | { kind: "error"; error: JsonSyntaxError };

interface OpenState {
  readonly base: "default" | "all" | "none";
  readonly toggled: ReadonlySet<string>;
}

const INITIAL_OPEN: OpenState = { base: "default", toggled: new Set() };

function isOpenIn(state: OpenState, count: number, path: string): boolean {
  const base =
    state.base === "all" ? true : state.base === "none" ? false : count <= OPEN_ALL_LIMIT;
  return base !== state.toggled.has(path);
}

function openTo(state: OpenState, count: number, path: string): OpenState {
  const closed = ancestorPaths(path).filter((ancestor) => !isOpenIn(state, count, ancestor));
  if (closed.length === 0) return state;
  const toggled = new Set(state.toggled);
  for (const ancestor of closed) if (!toggled.delete(ancestor)) toggled.add(ancestor);
  return { base: state.base, toggled };
}

interface RowMarks {
  readonly label: FindMark[];
  readonly value: FindMark[];
}

export interface TreeFormat {
  readonly name: string;
  readonly parse: (source: string) => JsonValue;
}

const JSON_FORMAT: TreeFormat = { name: "JSON", parse: parseJson };

function parse(source: string, format: TreeFormat): Parsed {
  if (source.length > MAX_TREE_CHARS) return { kind: "too_large" };
  if (source.trim() === "") return { kind: "empty" };
  try {
    const root = format.parse(source);
    return { kind: "ok", root, count: countValues(root) };
  } catch (error) {
    if (error instanceof JsonSyntaxError) return { kind: "error", error };
    throw error;
  }
}

export function JsonTreePreview({
  source,
  format = JSON_FORMAT,
}: {
  source: string;
  format?: TreeFormat;
}) {
  const { t } = useTranslation();
  const parsed = useMemo(() => parse(source, format), [source, format]);

  if (parsed.kind === "ok") {
    return <JsonTree root={parsed.root} count={parsed.count} format={format.name} />;
  }
  return (
    <div
      role="status"
      className="h-full p-4 text-app-ui-sm text-muted-foreground bg-[var(--surface-backdrop-bg)]"
    >
      {parsed.kind === "empty"
        ? t("jsonPreview.empty")
        : parsed.kind === "too_large"
          ? t("jsonPreview.too_large", { mb: MAX_TREE_CHARS / 1024 / 1024 })
          : t("jsonPreview.syntax_error", {
              format: format.name,
              line: parsed.error.line,
              column: parsed.error.column,
            })}
    </div>
  );
}

function JsonTree({ root, count, format }: { root: JsonValue; count: number; format: string }) {
  const { t } = useTranslation();
  const id = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(INITIAL_OPEN);
  const [activePath, setActivePath] = useState<string | null>(null);

  const isOpen = useCallback((path: string) => isOpenIn(open, count, path), [open, count]);
  const rows = useMemo(() => visibleRows(root, isOpen), [root, isOpen]);
  const activeIndex = activePath === null ? -1 : rows.findIndex((row) => row.path === activePath);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: 20,
  });

  const toggle = useCallback((path: string) => {
    setOpen((state) => {
      const toggled = new Set(state.toggled);
      if (!toggled.delete(path)) toggled.add(path);
      return { base: state.base, toggled };
    });
  }, []);

  const finder = useRowFinder(TOOLBAR_PX + 8);
  const { find, current, reveal } = finder;
  const finding = find !== null;
  const allRows = useMemo(() => (finding ? visibleRows(root, () => true) : []), [finding, root]);
  const matches = useMemo(
    () =>
      find
        ? treeMatches(allRows, (text) =>
            findMatches(text, find.query, find.caseSensitive, MAX_FIND_MATCHES),
          )
        : [],
    [find, allRows],
  );
  const currentMatch = useCurrentMatch(finder, matches, () => {
    const top = rows[Math.floor((scrollRef.current?.scrollTop ?? 0) / ROW_PX)];
    return top ? allRows.findIndex((row) => row.path === top.path) : 0;
  });

  useEffect(() => {
    if (!currentMatch || !reveal.current) return;
    const index = rows.findIndex((row) => row.path === currentMatch.path);
    if (index === -1) {
      setOpen((state) => openTo(state, count, currentMatch.path));
      return;
    }
    reveal.current = false;
    virtualizer.scrollToIndex(index, { align: "center" });
    return revealCurrentMark(scrollRef.current);
  }, [currentMatch, rows, count, virtualizer, reveal]);

  const marks = useMemo(() => {
    const byRow = new Map<string, RowMarks>();
    matches.forEach((match, index) => {
      let row = byRow.get(match.path);
      if (!row) {
        row = { label: [], value: [] };
        byRow.set(match.path, row);
      }
      row[match.part].push({ start: match.start, end: match.end, current: index === current });
    });
    return byRow;
  }, [matches, current]);

  const moveTo = (index: number) => {
    const to = Math.max(0, Math.min(rows.length - 1, index));
    const row = rows[to];
    if (!row) return;
    setActivePath(row.path);
    virtualizer.scrollToIndex(to);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = rows[activeIndex];
    const opens = row !== undefined && hasChildren(row.value);
    switch (event.key) {
      case "ArrowDown":
        moveTo(activeIndex + 1);
        break;
      case "ArrowUp":
        moveTo(activeIndex <= 0 ? 0 : activeIndex - 1);
        break;
      case "Home":
        moveTo(0);
        break;
      case "End":
        moveTo(rows.length - 1);
        break;
      case "ArrowRight":
        if (!row) moveTo(0);
        else if (opens && !isOpen(row.path)) toggle(row.path);
        else if (opens) moveTo(activeIndex + 1);
        break;
      case "ArrowLeft": {
        if (!row) break;
        if (opens && isOpen(row.path)) {
          toggle(row.path);
          break;
        }
        let parent = activeIndex - 1;
        while (parent >= 0 && (rows[parent]?.depth ?? 0) >= row.depth) parent--;
        if (parent >= 0) moveTo(parent);
        break;
      }
      case "Enter":
      case " ":
        if (opens) toggle(row.path);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--surface-backdrop-bg)]">
      <div className="flex shrink-0 items-center justify-end gap-1 px-2 py-1 border-b border-border">
        <IconButton
          label={t("jsonPreview.expand_all")}
          onClick={() => setOpen({ base: "all", toggled: new Set() })}
        >
          <ChevronsUpDown className="size-3.5" />
        </IconButton>
        <IconButton
          label={t("jsonPreview.collapse_all")}
          onClick={() => setOpen({ base: "none", toggled: new Set() })}
        >
          <ChevronsDownUp className="size-3.5" />
        </IconButton>
      </div>
      <div
        ref={scrollRef}
        role="tree"
        tabIndex={0}
        aria-label={t("jsonPreview.label", { format })}
        aria-activedescendant={activeIndex >= 0 ? `${id}-${activeIndex}` : undefined}
        onKeyDown={onKeyDown}
        className="app-scrollbar flex-1 min-h-0 overflow-auto font-mono text-app-ui-sm outline-none"
      >
        <div
          className="relative w-max"
          style={{ height: virtualizer.getTotalSize(), minWidth: "max(100%, 1px)" }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            const opens = hasChildren(row.value);
            const expanded = opens && isOpen(row.path);
            return (
              // biome-ignore lint/a11y/useFocusableInteractive: the tree holds the focus, and names the row it is on with aria-activedescendant.
              // biome-ignore lint/a11y/useKeyWithClickEvents: the tree's keys move between rows and toggle them.
              <div
                key={item.key}
                id={`${id}-${item.index}`}
                role="treeitem"
                aria-level={row.depth + 1}
                aria-expanded={opens ? expanded : undefined}
                aria-selected={item.index === activeIndex}
                className={cn(
                  "absolute left-0 flex w-full items-center gap-1 pr-4 whitespace-nowrap select-text",
                  item.index === activeIndex && "bg-[var(--state-selected-bg)]",
                )}
                style={{
                  height: ROW_PX,
                  transform: `translateY(${item.start}px)`,
                  paddingLeft: 8 + row.depth * INDENT_PX,
                }}
                onClick={() => {
                  setActivePath(row.path);
                  if (opens && (window.getSelection()?.isCollapsed ?? true)) toggle(row.path);
                }}
              >
                <span className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                  {opens && (
                    <ChevronRight
                      className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
                    />
                  )}
                </span>
                <RowText row={row} marks={marks.get(row.path)} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function RowText({ row, marks }: { row: JsonRow; marks?: RowMarks }) {
  const { t } = useTranslation();
  const { label, value } = row;
  const text = valueText(value);
  const line = (part: string, at?: readonly FindMark[]) =>
    at && at.length > 0 ? <MarkedLine line={part} marks={at} /> : part;
  return (
    <>
      {label !== null && (
        <span>
          <span
            className={
              typeof label === "number" ? "text-muted-foreground" : "text-[var(--syntax-property)]"
            }
          >
            {line(labelText(label), marks?.label)}
          </span>
          <span className="text-muted-foreground">:</span>
        </span>
      )}
      {value.kind === "object" ? (
        <span className="text-muted-foreground">
          {value.entries.length === 0
            ? "{}"
            : t("jsonPreview.keys", { count: value.entries.length })}
        </span>
      ) : value.kind === "array" ? (
        <span className="text-muted-foreground">
          {value.items.length === 0 ? "[]" : t("jsonPreview.items", { count: value.items.length })}
        </span>
      ) : (
        <span
          className={
            value.kind === "string"
              ? "text-[var(--syntax-string)]"
              : value.kind === "number"
                ? "text-[var(--syntax-number)]"
                : "text-[var(--syntax-constant)]"
          }
          title={value.kind === "string" ? stringTitle(value.value) : undefined}
        >
          {line(text ?? "", marks?.value)}
        </span>
      )}
    </>
  );
}

function stringTitle(value: string): string | undefined {
  const text = JSON.stringify(value);
  return text.length > 80 ? text.slice(0, MAX_TITLE_CHARS) : undefined;
}
