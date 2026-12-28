import type { ILink, ILinkHandler } from "@xterm/xterm";
import { webUrlsIn } from "../../../shared/text/web-urls";
import { cellAt, rowAt, rowsText } from "./buffer-rows";
import type { BufferLike, Disposable, TerminalLike } from "./controller-types";

const MAX_WRAPPED_ROWS = 60;

export function webLinksOn(buffer: BufferLike, y: number): Pick<ILink, "text" | "range">[] {
  const wrapped = (row: number) => buffer.getLine?.(row)?.isWrapped === true;
  let from = y;
  while (from > 0 && y - from < MAX_WRAPPED_ROWS && wrapped(from)) from--;
  let to = y + 1;
  while (to - y < MAX_WRAPPED_ROWS && wrapped(to)) to++;
  const { text, starts } = rowsText(buffer, from, to);
  const placeOf = (offset: number) => {
    const row = rowAt(starts, offset);
    const line = buffer.getLine?.(from + row);
    const cell = line && cellAt(line, offset - (starts[row] as number));
    return cell ? { ...cell, y: from + row } : null;
  };
  return webUrlsIn(text).flatMap(({ start, end, url }) => {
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
