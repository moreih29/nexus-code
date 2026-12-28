import type { ILink, ILinkHandler } from "@xterm/xterm";
import { webUrlsIn } from "../../../shared/text/web-urls";
import { type AnsiLineLike, type CellLike, carriesInOsc, type RowUrls } from "./buffer-ansi";
import { cellAt, rowAt, rowsText } from "./buffer-rows";
import type { BufferLike, Disposable, TerminalLike } from "./controller-types";
import { cutAddressAt, cutAddressFrom, type RowPart } from "./cut-addresses";

const MAX_WRAPPED_ROWS = 60;

type WebLink = Pick<ILink, "text" | "range">;

function wrappedRows(buffer: BufferLike, y: number): RowPart[] {
  const wrapped = (row: number) => buffer.getLine?.(row)?.isWrapped === true;
  let from = y;
  while (from > 0 && y - from < MAX_WRAPPED_ROWS && wrapped(from)) from--;
  let to = y + 1;
  while (to - y < MAX_WRAPPED_ROWS && wrapped(to)) to++;
  const { text, starts } = rowsText(buffer, from, to);
  return Array.from({ length: to - from }, (_, i) => ({
    y: from + i,
    from: 0,
    text: text.slice(starts[i], starts[i + 1]),
  }));
}

function linksIn(buffer: BufferLike, rows: readonly RowPart[], y: number): WebLink[] {
  const starts = [0];
  for (const row of rows) starts.push((starts.at(-1) as number) + row.text.length);
  const placeOf = (offset: number) => {
    const i = rowAt(starts, offset);
    const row = rows[i] as RowPart;
    const line = buffer.getLine?.(row.y);
    const cell = line && cellAt(line, row.from + offset - (starts[i] as number));
    return cell ? { ...cell, y: row.y } : null;
  };
  return webUrlsIn(rows.map((row) => row.text).join("")).flatMap(({ start, end, url }) => {
    const first = placeOf(start);
    const last = placeOf(end - 1);
    if (!first || !last || first.y > y || last.y < y) return [];
    return [
      {
        text: url,
        range: {
          start: { x: first.x + 1, y: first.y + 1 },
          end: { x: last.x + last.width, y: last.y + 1 },
        },
      },
    ];
  });
}

function onRow(link: WebLink, row: RowPart, line: AnsiLineLike): WebLink {
  const { start, end } = link.range;
  const y = row.y + 1;
  const last = cellAt(line, row.from + row.text.length - 1);
  return {
    text: link.text,
    range: {
      start: start.y === y ? start : { x: cellAt(line, row.from).x + 1, y },
      end: end.y === y ? end : { x: last.x + last.width, y },
    },
  };
}

function cutLinks(buffer: BufferLike, rows: readonly RowPart[], y: number): WebLink[] {
  const row = rows.find((part) => part.y === y);
  const line = buffer.getLine?.(y);
  return row && line ? linksIn(buffer, rows, y).map((link) => onRow(link, row, line)) : [];
}

export function webLinksOn(buffer: BufferLike, y: number): WebLink[] {
  const cut = cutAddressAt(buffer, y);
  return cut ? cutLinks(buffer, cut, y) : linksIn(buffer, wrappedRows(buffer, y), y);
}

interface LinkCell extends CellLike {
  hasExtendedAttrs?(): number;
  readonly extended?: { readonly urlId?: number };
}

interface LinkService {
  _core?: {
    _oscLinkService?: { getLinkData?(id: number): { readonly uri?: unknown } | undefined };
  };
}

function hiddenUrlOf(term: TerminalLike, cell: LinkCell): string | undefined {
  const id = cell.hasExtendedAttrs?.() ? cell.extended?.urlId : 0;
  if (!id) return undefined;
  const uri = (term as LinkService)._core?._oscLinkService?.getLinkData?.(id)?.uri;
  return typeof uri === "string" && carriesInOsc(uri) ? uri : undefined;
}

export function rowUrlsOf(term: TerminalLike): RowUrls {
  const buffer = term.buffer.active;
  let cut: readonly RowPart[] = [];
  let last = -1;
  return (y) => {
    const find = y === last + 1 ? cutAddressFrom : cutAddressAt;
    if (!cut.some((row) => row.y === y)) cut = find(buffer, y) ?? [];
    last = y;
    const links = cutLinks(buffer, cut, y);
    return (x, cell) =>
      hiddenUrlOf(term, cell) ??
      links.find(({ range }) => range.start.x <= x + 1 && x + 1 <= range.end.x)?.text;
  };
}

export function installWebLinks(term: TerminalLike, handler: ILinkHandler): Disposable {
  return term.registerLinkProvider({
    provideLinks(y, show) {
      const links = webLinksOn(term.buffer.active, y - 1);
      show(
        links.map((link) => ({
          ...link,
          activate: (event, url) => handler.activate(event, url, link.range),
          hover: (event, url) => handler.hover?.(event, url, link.range),
          leave: (event, url) => handler.leave?.(event, url, link.range),
        })),
      );
    },
  });
}
