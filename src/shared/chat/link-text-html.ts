const RAW_START = /^<(?:script|pre|style|textarea)(?=[\s>]|$)/i;
const RAW_ENDS = ["</script>", "</pre>", "</style>", "</textarea>"];
const BLOCK_START = /^<\/?([A-Za-z][A-Za-z0-9]*)(?=[\s>]|\/>|$)/;
const LONE_TAG =
  /^(?:<[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][\w.:-]*(?:[ \t]*=[ \t]*(?:[^\s"'=<>`]+|'[^'\n\r]*'|"[^"\n\r]*"))?)*[ \t]*\/?>|<\/[A-Za-z][A-Za-z0-9-]*[ \t]*>)[ \t]*$/;
const BLOCK_NAMES = new Set(
  [
    "address article aside base basefont blockquote body caption center col colgroup dd details",
    "dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6",
    "head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option p",
    "param search section summary table tbody td tfoot th thead title tr track ul",
  ]
    .join(" ")
    .split(" "),
);

export interface HtmlStart {
  readonly ends: readonly string[];
  readonly interrupts: boolean;
}

const BLANK_ENDED: HtmlStart = { ends: [], interrupts: true };
const LONE: HtmlStart = { ends: [], interrupts: false };

export function htmlBlockAt(text: string, at: number, end: number): HtmlStart | null {
  if (text[at] !== "<") return null;
  const line = text.slice(at, end);
  if (RAW_START.test(line)) return { ends: RAW_ENDS, interrupts: true };
  if (line.startsWith("<!--")) return { ends: ["-->"], interrupts: true };
  if (line.startsWith("<?")) return { ends: ["?>"], interrupts: true };
  if (line.startsWith("<![CDATA[")) return { ends: ["]]>"], interrupts: true };
  if (/^<![A-Za-z]/.test(line)) return { ends: [">"], interrupts: true };
  const name = BLOCK_START.exec(line)?.[1]?.toLowerCase();
  if (name !== undefined && BLOCK_NAMES.has(name)) return BLANK_ENDED;
  if (LONE_TAG.test(line)) return LONE;
  return null;
}

export function htmlEndsIn(start: HtmlStart, text: string, from: number, to: number): boolean {
  const line = text.slice(from, to).toLowerCase();
  return start.ends.some((end) => line.includes(end));
}

export function thematicBreakAt(text: string, at: number, end: number): boolean {
  const char = text[at];
  if (char !== "-" && char !== "*" && char !== "_") return false;
  let count = 0;
  for (let i = at; i < end; i++) {
    if (text[i] === char) count++;
    else if (text[i] !== " " && text[i] !== "\t") return false;
  }
  return count >= 3;
}

export function ruleTailFrom(text: string, from: number, end: number): number {
  let i = end;
  let char = "";
  while (i > from) {
    const c = text[i - 1] as string;
    if (c === " " || c === "\t") i--;
    else if (char === "" && (c === "-" || c === "*" || c === "_")) char = c;
    else if (c === char) i--;
    else break;
  }
  return i;
}

export function setextUnderlineAt(text: string, at: number, end: number): boolean {
  const char = text[at];
  if (char !== "=" && char !== "-") return false;
  let i = at;
  while (i < end && text[i] === char) i++;
  for (; i < end; i++) if (text[i] !== " " && text[i] !== "\t") return false;
  return true;
}
