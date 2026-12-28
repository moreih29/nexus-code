import type { ILink, ILinkHandler } from "@xterm/xterm";
import { webUrlsIn } from "../../../shared/text/web-urls";
import { type AnsiLineLike, type CellLike, carriesInOsc, type RowUrls } from "./buffer-ansi";
import { cellAt, rowAt, wrappedLine } from "./buffer-rows";
import type { BufferLike, Disposable, TerminalLike } from "./controller-types";
import { keepCutAddresses, lengthOf, rememberedAddressAt } from "./cut-address-memory";
import { cutAddressAt, cutAddressFrom, type RowPart } from "./cut-addresses";

type WebLink = Pick<ILink, "text" | "range">;

function wrappedRows(buffer: BufferLike, y: number): RowPart[] {
  const { first, text, starts } = wrappedLine(buffer, y);
  return starts
    .slice(0, -1)
    .map((start, i) => ({ y: first + i, from: 0, text: text.slice(start, starts[i + 1]) }));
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

function longerOf(one: RowPart[] | null, other: RowPart[] | null): RowPart[] | null {
  return one && other && lengthOf(other) > lengthOf(one) ? other : (one ?? other);
}

export function webLinksOn(term: Pick<TerminalLike, "buffer">, y: number): WebLink[] {
  const buffer = term.buffer.active;
  const cut = longerOf(cutAddressAt(buffer, y), rememberedAddressAt(term, y));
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
    if (!cut.some((row) => row.y === y)) {
      const follows = y === last + 1;
      const find = follows ? cutAddressFrom : cutAddressAt;
      const known = rememberedAddressAt(term, y, follows);
      cut = longerOf(find(buffer, y), known) ?? [];
    }
    last = y;
    const links = cutLinks(buffer, cut, y);
    return (x, cell) =>
      hiddenUrlOf(term, cell) ??
      links.find(({ range }) => range.start.x <= x + 1 && x + 1 <= range.end.x)?.text;
  };
}

export function installWebLinks(term: TerminalLike, handler: ILinkHandler): Disposable {
  const memory = keepCutAddresses(term);
  const provider = term.registerLinkProvider({
    provideLinks(y, show) {
      const links = webLinksOn(term, y - 1);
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
  return {
    dispose() {
      provider.dispose();
      memory.dispose();
    },
  };
}
