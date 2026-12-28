import { ChevronDown } from "lucide-react";
import {
  type CSSProperties,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { TerminalCaret } from "../../../../packages/remote-protocol/src";
import { TERMINAL_PALETTES } from "../../../shared/editor/terminal-palette";
import type { OlderBlock } from "../../services/remote/terminal-older";
import type { TypedInput } from "../../services/remote/terminal-typing";
import { terminalKeyOf } from "../../services/remote/terminal-typing";
import {
  type Color,
  paletteColor,
  parseAnsi,
  type Run,
  type Style,
  sixteenOf,
  withCaret,
  withUrls,
} from "../../services/terminal/ansi-runs";
import { linesCutFromHead } from "../../services/terminal/line-numbers";
import {
  resolvedTerminalFontFamily,
  resolvedTerminalFontLigatures,
  resolvedTerminalFontSize,
  useTerminalStore,
} from "../../state/stores/terminal";
import { useThemeStore } from "../../state/stores/theme";
import { cn } from "../../utils/cn";
import { isImeComposing } from "../../utils/ime";
import { FindScope, type TerminalFocus } from "../find/find-scope";

const AT_END_PX = 24;
const LINE_HEIGHT = 1.2;
const SAMPLE = "0".repeat(100);

export interface ScreenSize {
  cols: number;
  rows: number;
}

export function screenSizeOf(pre: HTMLElement, sample: HTMLElement): ScreenSize | null {
  const style = getComputedStyle(pre);
  const width =
    pre.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
  const height =
    pre.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
  const cell = sample.getBoundingClientRect().width / SAMPLE.length;
  const line = Number.parseFloat(style.fontSize) * LINE_HEIGHT;
  if (!(cell > 0) || !(line > 0) || width <= 0 || height <= 0) return null;
  return {
    cols: Math.min(1000, Math.max(2, Math.floor(width / cell))),
    rows: Math.min(500, Math.max(1, Math.floor(height / line))),
  };
}

interface Colors {
  sixteen: readonly string[];
  foreground: string;
  background: string;
  cursor: string;
  cursorAccent: string;
}

function colorOf(color: Color, colors: Colors): string {
  return typeof color === "number" ? paletteColor(color, colors.sixteen) : color;
}

export function lookOf(style: Style, colors: Colors): CSSProperties | undefined {
  if (Object.keys(style).length === 0) return undefined;
  const fgIndex =
    style.bold && typeof style.fg === "number" && style.fg < 8 ? style.fg + 8 : style.fg;
  let fg = fgIndex === undefined ? undefined : colorOf(fgIndex, colors);
  let bg = style.bg === undefined ? undefined : colorOf(style.bg, colors);
  if (style.inverse) [fg, bg] = [bg ?? colors.background, fg ?? colors.foreground];
  if (style.dim) fg = `color-mix(in srgb, ${fg ?? colors.foreground} 50%, transparent)`;
  if (style.hidden) fg = "transparent";
  const lines = [style.underline && "underline", style.strike && "line-through"].filter(Boolean);
  return {
    ...(fg ? { color: fg } : {}),
    ...(bg ? { backgroundColor: bg } : {}),
    ...(style.bold ? { fontWeight: 700 } : {}),
    ...(style.italic ? { fontStyle: "italic" } : {}),
    ...(lines.length > 0 ? { textDecorationLine: lines.join(" ") } : {}),
  };
}

export function caretLook(style: Style, colors: Colors, focused: boolean): CSSProperties {
  const look = lookOf(style, colors) ?? {};
  return focused
    ? { ...look, color: colors.cursorAccent, backgroundColor: colors.cursor }
    : { ...look, outline: `1px solid ${colors.cursor}`, outlineOffset: -1 };
}

function runLook(run: Run, colors: Colors, focused: boolean): CSSProperties | undefined {
  return run.caret ? caretLook(run.style, colors, focused) : lookOf(run.style, colors);
}

function WebLink({
  url,
  look,
  onOpen,
  children,
}: {
  url: string;
  look: CSSProperties | undefined;
  onOpen: (url: string) => void;
  children: string;
}) {
  return (
    <a
      href={url}
      title={url}
      draggable={false}
      tabIndex={-1}
      className="cursor-pointer hover:underline"
      style={look}
      onClick={(e) => {
        e.preventDefault();
        if (!window.getSelection()?.toString()) onOpen(url);
      }}
    >
      {children}
    </a>
  );
}

const Line = memo(function Line({
  text,
  colors,
  end,
  caret,
  focused = false,
  onOpenUrl,
}: {
  text: string;
  colors: Colors;
  end: boolean;
  caret?: number;
  focused?: boolean;
  onOpenUrl: (url: string) => void;
}) {
  const runs = useMemo(() => {
    const parsed = parseAnsi(text);
    return withUrls(caret === undefined ? parsed : withCaret(parsed, caret));
  }, [text, caret]);
  return (
    <>
      {runs.map((run, i) => {
        const look = runLook(run, colors, focused);
        if (run.url) {
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: runs have no identity but their place
            <WebLink key={i} url={run.url} look={look} onOpen={onOpenUrl}>
              {run.text}
            </WebLink>
          );
        }
        return look ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: runs have no identity but their place
          <span key={i} style={look}>
            {run.text}
          </span>
        ) : (
          run.text
        );
      })}
      {end ? null : "\n"}
    </>
  );
});

const OlderLinesBlock = memo(function OlderLinesBlock({
  lines,
  colors,
  onOpenUrl,
}: {
  lines: readonly string[];
  colors: Colors;
  onOpenUrl: (url: string) => void;
}) {
  return (
    <div>
      {lines.map((line, i) => (
        <Line
          // biome-ignore lint/suspicious/noArrayIndexKey: a block only grows and shrinks at its end
          key={i}
          text={line}
          colors={colors}
          end={false}
          onOpenUrl={onOpenUrl}
        />
      ))}
    </div>
  );
});

export function RemoteTerminalScreen({
  text,
  older,
  onWantOlder,
  caret,
  typing,
  onSize,
  onOpenUrl,
}: {
  text: string;
  older: readonly OlderBlock[];
  onWantOlder: (wanted: boolean) => void;
  caret?: TerminalCaret;
  typing?: { type(input: TypedInput): void };
  onSize?: (size: ScreenSize) => void;
  onOpenUrl: (url: string) => void;
}) {
  const { t } = useTranslation();
  const themeId = useThemeStore((s) => s.resolved);
  useTerminalStore((s) => s.fontFamily);
  useTerminalStore((s) => s.fontSize);
  useTerminalStore((s) => s.fontLigatures);
  const palette = TERMINAL_PALETTES[themeId];
  const colors = useMemo<Colors>(
    () => ({
      sixteen: sixteenOf(palette),
      foreground: palette.foreground ?? "#ffffff",
      background: "var(--surface-island-bg)",
      cursor: palette.cursor ?? palette.foreground ?? "#ffffff",
      cursorAccent: palette.cursorAccent ?? "var(--surface-island-bg)",
    }),
    [palette],
  );
  const caretLine = caret?.line;
  const lines = useMemo(() => {
    const shown = text.trimEnd().split("\n");
    while (caretLine !== undefined && shown.length <= caretLine) shown.push("");
    return shown;
  }, [text, caretLine]);
  const shownBefore = useRef<{ lines: readonly string[]; first: number }>({ lines, first: 0 });
  const first = useMemo(() => {
    const before = shownBefore.current;
    const number = before.first + linesCutFromHead(before.lines, lines);
    shownBefore.current = { lines, first: number };
    return number;
  }, [lines]);
  const ref = useRef<HTMLPreElement>(null);
  const sample = useRef<HTMLSpanElement>(null);
  const sized = useRef(onSize);
  sized.current = onSize;
  const measured = onSize !== undefined;
  useEffect(() => {
    const pre = ref.current;
    const probe = sample.current;
    if (!measured || !pre || !probe) return;
    const report = () => {
      const size = screenSizeOf(pre, probe);
      if (size) sized.current?.(size);
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(pre);
    observer.observe(probe);
    return () => observer.disconnect();
  }, [measured]);
  const input = useRef<HTMLTextAreaElement>(null);
  const [typingHere, setTypingHere] = useState(false);
  const stuck = useRef(true);
  const size = useRef({ width: 0, height: 0 });
  const [away, setAway] = useState(false);
  const finding = useRef(false);
  const tellWanted = () => {
    const el = ref.current;
    if (finding.current) onWantOlder(true);
    else if (stuck.current) onWantOlder(false);
    else if (el && el.scrollTop < el.clientHeight) onWantOlder(true);
  };
  const olderBefore = useRef(older);
  const olderRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new text keeps the end in sight
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (stuck.current) el.scrollTop = el.scrollHeight;
    else if (el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX) {
      stuck.current = true;
      setAway(false);
    }
  }, [lines]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const before = olderBefore.current;
    olderBefore.current = older;
    if (stuck.current) el.scrollTop = el.scrollHeight;
    else if (before.length === 0) el.scrollTop += olderRef.current?.offsetHeight ?? 0;
  }, [older]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      size.current = { width: el.clientWidth, height: el.clientHeight };
      if (stuck.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const toEnd = (smooth: boolean) => {
    const el = ref.current;
    stuck.current = true;
    setAway(false);
    el?.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };
  const opens = useRef(onOpenUrl);
  opens.current = onOpenUrl;
  const openUrl = useCallback((url: string) => opens.current(url), []);
  const terminal = useMemo<TerminalFocus>(
    () => ({
      focus() {
        input.current?.focus({ preventScroll: true });
        return input.current !== null;
      },
    }),
    [],
  );
  const type = (given: TypedInput) => {
    typing?.type(given);
    toEnd(false);
  };
  const typeHeld = (box: HTMLTextAreaElement) => {
    const held = box.value;
    box.value = "";
    if (held) type({ text: held, typed: true });
  };

  return (
    <FindScope
      className={cn("min-h-0 flex-1", typingHere && "ring-1 ring-ring ring-inset")}
      terminal={terminal}
      onOpenChange={(open) => {
        finding.current = open;
        tellWanted();
      }}
    >
      <pre
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget;
          const { width, height } = size.current;
          if (el.clientWidth !== width || el.clientHeight !== height) return;
          const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX;
          stuck.current = atEnd;
          setAway(!atEnd);
          tellWanted();
        }}
        onMouseUp={() => {
          if (typing && !window.getSelection()?.toString()) {
            input.current?.focus({ preventScroll: true });
          }
        }}
        className={cn(
          "app-scrollbar absolute inset-0 m-0 overflow-auto py-1.5 pr-3 pl-3 selection:bg-(--remote-terminal-selection)",
          "whitespace-pre-wrap break-all",
          typing && "cursor-text",
        )}
        style={
          {
            fontFamily: resolvedTerminalFontFamily(),
            fontSize: resolvedTerminalFontSize(),
            lineHeight: LINE_HEIGHT,
            color: colors.foreground,
            fontVariantLigatures: resolvedTerminalFontLigatures() ? "normal" : "none",
            "--remote-terminal-selection": palette.selectionBackground,
          } as CSSProperties
        }
        data-testid="remote-terminal"
      >
        {measured && (
          <span
            aria-hidden
            className="pointer-events-none invisible absolute top-0 left-0 size-0 overflow-hidden"
          >
            <span ref={sample} className="inline-block whitespace-pre">
              {SAMPLE}
            </span>
          </span>
        )}
        {older.length > 0 && (
          <div ref={olderRef}>
            {older.map((block) => (
              <OlderLinesBlock
                key={block.id}
                lines={block.lines}
                colors={colors}
                onOpenUrl={openUrl}
              />
            ))}
          </div>
        )}
        {lines.map((line, i) => (
          <Line
            // biome-ignore lint/suspicious/noArrayIndexKey: a line's number stays its own as lines before it go
            key={first + i}
            text={line}
            colors={colors}
            end={i === lines.length - 1}
            onOpenUrl={openUrl}
            {...(i === caretLine ? { caret: caret?.column, focused: typingHere } : {})}
          />
        ))}
      </pre>
      {typing && (
        <textarea
          ref={input}
          aria-label={t("agentView.remote.terminalInput")}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onFocus={() => setTypingHere(true)}
          onBlur={() => setTypingHere(false)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            const key = terminalKeyOf(e);
            if (!key) return;
            e.preventDefault();
            typeHeld(e.currentTarget);
            type({ keys: [key] });
          }}
          onInput={(e) => {
            if ((e.nativeEvent as InputEvent).isComposing) return;
            typeHeld(e.currentTarget);
          }}
          onCompositionEnd={(e) => typeHeld(e.currentTarget)}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text/plain");
            if (!pasted) return;
            e.preventDefault();
            typeHeld(e.currentTarget);
            type({ text: pasted });
          }}
          className="pointer-events-none absolute bottom-0 left-0 size-px resize-none overflow-hidden opacity-0"
          data-testid="remote-terminal-input"
        />
      )}
      {away && (
        <button
          type="button"
          onClick={() => toEnd(true)}
          title={t("agentView.remote.terminalToEnd")}
          aria-label={t("agentView.remote.terminalToEnd")}
          className="absolute right-4 bottom-3 rounded-full border border-border bg-popover p-1.5 text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className="size-4" />
        </button>
      )}
    </FindScope>
  );
}
