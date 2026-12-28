import { cursorRow, lineAt, lineTextAt } from "./buffer-rows";
import {
  CURSOR_ANSWER_MS,
  CURSOR_QUERY,
  consoleRowsMayDiffer,
  noteCursorQuery,
} from "./console-cursor";
import type { TerminalLike } from "./controller-types";
import { cursorTo } from "./keep-cursor";
import { cursorIsBeingPlaced } from "./keep-top-row";

type Target = Pick<TerminalLike, "buffer" | "cols" | "rows" | "resize" | "write"> & {
  options: Pick<TerminalLike["options"], "reflowCursorLine">;
};

interface Output {
  readonly data: string;
  readonly done?: () => void;
}

const LINE_REDRAW =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences
  /\x1b\[(\d+);(\d+)H\x1b\[J\x1b\[\1;\2H((?:[^\x1b]|\x1b\[\d*K)*)\x1b\[(\d+);(\d+)H/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences
const TYPED_ECHO = /\x1b\[(\d+);(\d+)[Hf][^\x1b]+\x1b\[\d+;\d+[Hf]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences
const TYPED_ECHOES = /\x1b\[(\d+;\d+)H([^\x1b]+)\x1b\[(\d+;\d+)H/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences
const ERASE_TO_END = /\x1b\[\d*K/g;

export class LineRedraws {
  private held: Output[] | null = null;
  private queriedAt = Number.NEGATIVE_INFINITY;

  write(term: Target, data: string, done?: () => void): void {
    noteCursorQuery(term, data);
    if (this.held) {
      this.held.push({ data, done });
      return;
    }
    if (!term.options.reflowCursorLine) {
      term.write(data, done);
      return;
    }
    const redraw = LINE_REDRAW.exec(data);
    if (redraw) {
      this.settleRows(term, data, done, redraw, () => followRedraw(term, redraw));
      return;
    }
    const output = this.markTypedEchoes(data);
    const echo = consoleRowsMayDiffer(term) ? TYPED_ECHO.exec(output) : null;
    if (echo) {
      this.settleRows(term, output, done, echo, () => followEcho(term, echo));
      return;
    }
    term.write(output, done);
  }

  private markTypedEchoes(data: string): string {
    const now = performance.now();
    if (data.includes(CURSOR_QUERY)) this.queriedAt = now;
    return now - this.queriedAt > CURSOR_ANSWER_MS
      ? data
      : data.replace(TYPED_ECHOES, "\x1b[$1f$2\x1b[$3f");
  }

  private settleRows(
    term: Target,
    data: string,
    done: (() => void) | undefined,
    { 0: sequence, index }: RegExpExecArray,
    settle: () => void,
  ): void {
    this.held = [{ data: data.slice(index + sequence.length), done }];
    const settleOnceCursorIsPlaced = () => {
      if (cursorIsBeingPlaced(term)) {
        term.write("", settleOnceCursorIsPlaced);
        return;
      }
      settle();
      const held = this.held ?? [];
      this.held = null;
      for (const output of held) this.write(term, output.data, output.done);
    };
    term.write(data.slice(0, index), settleOnceCursorIsPlaced);
  }
}

function followRedraw(
  term: Target,
  [sequence, , , typed = "", row, column]: RegExpExecArray,
): void {
  if (!showsAlready(term, typed.replace(ERASE_TO_END, ""))) term.write(sequence);
  else if (term.buffer.active.cursorX === Number(column) - 1)
    moveCursorLineTo(term, Number(row) - 1);
}

function followEcho(term: Target, [sequence, row, column]: RegExpExecArray): void {
  const { active } = term.buffer;
  if (active.type !== "alternate" && active.cursorX === Number(column) - 1)
    moveCursorLineTo(term, Number(row) - 1);
  term.write(sequence);
}

function showsAlready(term: Target, typed: string): boolean {
  const { active } = term.buffer;
  return (
    active.type !== "alternate" &&
    lineTextAt(active, cursorRow(active), term.cols).trimEnd().endsWith(typed.trimEnd())
  );
}

function moveCursorLineTo(term: Target, row: number): void {
  const { active } = term.buffer;
  if ((active.cursorY ?? 0) < row) bringBackScrolledLines(term);
  const { cursorX = 0, cursorY = 0 } = active;
  if (cursorY > row)
    term.write(cursorTo(term.rows - 1, 0) + "\n".repeat(cursorY - row) + cursorTo(row, cursorX));
}

function bringBackScrolledLines(term: Target): void {
  const { cols, rows } = term;
  const { active } = term.buffer;
  const top = active.baseY ?? 0;
  let last = top + rows - 1;
  while (last > cursorRow(active) && !lineAt(active, last)?.translateToString(true)) last--;
  term.resize(cols, last - top + 1);
  term.resize(cols, rows);
}
