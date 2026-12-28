import { CaseSensitive, ChevronDown, ChevronUp, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  createDomFinder,
  FIND_COLORS,
  type Finder,
  MAX_FIND_MATCHES,
} from "../../services/find/dom-finder";
import { FIND_EVENT } from "../../services/find/find-event";
import { createFindHighlights } from "../../services/find/find-highlights";
import { findMatches } from "../../services/find/find-matches";
import { cn } from "../../utils/cn";
import { IconButton } from "../ui/icon-button";

export interface FindResult {
  readonly total: number;
  readonly current: number;
}

interface FindScopeValue {
  register(finder: Finder): () => void;
  report(result: FindResult): void;
  open(): void;
  close(): void;
}

const FindScopeContext = createContext<FindScopeValue | null>(null);

export function useFinder(create: (report: (result: FindResult) => void) => Finder): void {
  const scope = useContext(FindScopeContext);
  useEffect(() => {
    if (!scope) return;
    const finder = create(scope.report);
    const unregister = scope.register(finder);
    return () => {
      unregister();
      finder.clear();
    };
  }, [scope, create]);
}

export function useFindBar(): { open(): void; close(): void } {
  const scope = useContext(FindScopeContext);
  return useMemo(() => ({ open: () => scope?.open(), close: () => scope?.close() }), [scope]);
}

let scopes = 0;

const NO_RESULT: FindResult = { total: 0, current: 0 };

export interface TerminalFocus {
  focus(): boolean;
}

export function FindScope({
  children,
  className,
  terminal,
  onOpenChange,
}: {
  children: ReactNode;
  className?: string;
  terminal?: TerminalFocus;
  onOpenChange?: (open: boolean) => void;
}): React.JSX.Element {
  const newestFirst = terminal !== undefined;
  const terminalRef = useRef(terminal);
  terminalRef.current = terminal;
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [result, setResult] = useState<FindResult>(NO_RESULT);
  const [custom, setCustom] = useState<Finder | null>(null);
  const ownRef = useRef<Finder | null>(null);
  const nameRef = useRef("");
  if (!nameRef.current) nameRef.current = `nexus-find-${++scopes}`;

  const finder = useCallback((): Finder => {
    if (custom) return custom;
    ownRef.current ??= createDomFinder(
      () => contentRef.current,
      findMatches,
      MAX_FIND_MATCHES,
      createFindHighlights(nameRef.current, FIND_COLORS),
      (total, current) => setResult({ total, current }),
      newestFirst,
    );
    return ownRef.current;
  }, [custom, newestFirst]);

  const openBar = useCallback(() => {
    flushSync(() => setOpen(true));
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    if (!terminalRef.current?.focus()) rootRef.current?.focus();
  }, []);
  const openRef = useRef(open);
  openRef.current = open;
  const tellOpen = useRef(onOpenChange);
  tellOpen.current = onOpenChange;
  useEffect(() => tellOpen.current?.(open), [open]);

  const value = useMemo<FindScopeValue>(
    () => ({
      register(next) {
        setCustom(next);
        return () => setCustom((now) => (now === next ? null : now));
      },
      report: setResult,
      open: openBar,
      close: () => {
        if (openRef.current) close();
      },
    }),
    [openBar, close],
  );

  useEffect(() => {
    if (!open) return;
    if (custom) ownRef.current?.clear();
    const active = finder();
    const timer = setTimeout(() => active.search(query, caseSensitive), query ? 100 : 0);
    return () => clearTimeout(timer);
  }, [open, query, caseSensitive, finder, custom]);

  useEffect(() => {
    if (open) return;
    finder().clear();
    setResult(NO_RESULT);
  }, [open, finder]);

  useEffect(() => () => ownRef.current?.clear(), []);

  useEffect(() => {
    const root = rootRef.current;
    if (!newestFirst || !root) return;
    root.addEventListener(FIND_EVENT, openBar);
    return () => root.removeEventListener(FIND_EVENT, openBar);
  }, [newestFirst, openBar]);

  const move = (direction: 1 | -1) => finder().move(direction);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (terminal && !(e.target as Element).closest("search")) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && !e.altKey && !e.shiftKey && key === "f") {
      e.preventDefault();
      e.stopPropagation();
      openBar();
    } else if (open && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (open && (e.key === "F3" || (mod && !e.altKey && key === "g"))) {
      e.preventDefault();
      e.stopPropagation();
      move(e.shiftKey ? -1 : 1);
    }
  };

  return (
    <FindScopeContext.Provider value={value}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: keys of the whole preview */}
      <div
        ref={rootRef}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-terminal={terminal ? "" : undefined}
        className={cn("relative flex flex-col outline-none", className)}
      >
        <div ref={contentRef} className="flex flex-col flex-1 min-h-0">
          {children}
        </div>
        {open && (
          <FindBar
            inputRef={inputRef}
            query={query}
            onQuery={setQuery}
            caseSensitive={caseSensitive}
            onCaseSensitive={setCaseSensitive}
            result={result}
            onMove={move}
            onEnter={(back) => move(back === newestFirst ? 1 : -1)}
            onClose={close}
            top={custom?.barTop ?? BAR_TOP}
          />
        )}
      </div>
    </FindScopeContext.Provider>
  );
}

const BAR_TOP = 8;

function FindBar({
  inputRef,
  query,
  onQuery,
  caseSensitive,
  onCaseSensitive,
  result,
  onMove,
  onEnter,
  onClose,
  top,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (query: string) => void;
  caseSensitive: boolean;
  onCaseSensitive: (on: boolean) => void;
  result: FindResult;
  onMove: (direction: 1 | -1) => void;
  onEnter: (back: boolean) => void;
  onClose: () => void;
  top: number;
}): React.JSX.Element {
  const { t } = useTranslation();
  const searched = query.trim() !== "";
  const count = !searched
    ? ""
    : result.total === 0
      ? t("previewFind.none")
      : t("previewFind.count", { current: result.current, total: result.total });
  return (
    <search
      className="absolute right-4 z-30 flex max-w-[calc(100%-1rem)] items-center gap-0.5 floating-panel py-1 pl-2 pr-1"
      style={{ top }}
    >
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onEnter(e.shiftKey);
          }
        }}
        placeholder={t("previewFind.placeholder")}
        aria-label={t("previewFind.placeholder")}
        spellCheck={false}
        className="h-6 w-44 min-w-0 shrink bg-transparent text-app-ui-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      <span
        aria-live="polite"
        className={cn(
          "min-w-16 shrink-0 px-1 text-right text-app-ui-sm tabular-nums whitespace-nowrap",
          searched && result.total === 0 ? "text-[var(--state-error-fg)]" : "text-muted-foreground",
        )}
      >
        {count}
      </span>
      <IconButton
        label={t("previewFind.matchCase")}
        className={cn(caseSensitive && "bg-[var(--state-selected-bg)] text-foreground")}
        aria-pressed={caseSensitive}
        onClick={() => onCaseSensitive(!caseSensitive)}
      >
        <CaseSensitive className="size-4" aria-hidden="true" />
      </IconButton>
      <IconButton
        label={t("previewFind.previous")}
        disabled={result.total === 0}
        onClick={() => onMove(-1)}
      >
        <ChevronUp className="size-4" aria-hidden="true" />
      </IconButton>
      <IconButton
        label={t("previewFind.next")}
        disabled={result.total === 0}
        onClick={() => onMove(1)}
      >
        <ChevronDown className="size-4" aria-hidden="true" />
      </IconButton>
      <IconButton label={t("previewFind.close")} onClick={onClose}>
        <X className="size-4" aria-hidden="true" />
      </IconButton>
    </search>
  );
}

export interface FindMark {
  readonly start: number;
  readonly end: number;
  readonly current: boolean;
}

export function MarkedLine({
  line,
  marks,
}: {
  line: string;
  marks: readonly FindMark[];
}): React.JSX.Element {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const mark of marks) {
    if (mark.start > at) parts.push(line.slice(at, mark.start));
    parts.push(
      <mark
        key={mark.start}
        data-find-current={mark.current ? "" : undefined}
        className="text-inherit"
        style={{ backgroundColor: mark.current ? FIND_COLORS.current : FIND_COLORS.match }}
      >
        {line.slice(mark.start, mark.end)}
      </mark>,
    );
    at = mark.end;
  }
  if (at < line.length) parts.push(line.slice(at));
  return <>{parts}</>;
}
