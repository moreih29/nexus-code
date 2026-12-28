export interface WebUrl {
  readonly start: number;
  readonly end: number;
  readonly url: string;
}

export const ADDRESS_CHAR = String.raw`[^\s\p{Cc}<>"'\x60|\\^\u2018-\u201f\u2026\u2500-\u25ff\u3000-\u303f\uff01-\uff0f\uff1a-\uff20]`;
const WRITTEN = new RegExp(String.raw`\bhttps?:\/\/${ADDRESS_CHAR}+`, "giu");
const CLOSES: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };
const OPENS = new Set(Object.values(CLOSES));
const TRAILING = /[.,;:!?*~([{]+$/;
const WORD_AFTER_ADDRESS =
  /(?<=[A-Za-z0-9])[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function balancedLength(text: string): number {
  const open: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (OPENS.has(char)) open.push(char);
    else if (char in CLOSES && open.pop() !== CLOSES[char]) return i;
  }
  return text.length;
}

function addressIn(written: string): string {
  const word = written.search(WORD_AFTER_ADDRESS);
  const address = word < 0 ? written : written.slice(0, word);
  return address.slice(0, balancedLength(address)).replace(TRAILING, "");
}

export function webUrlsIn(text: string): WebUrl[] {
  const found: WebUrl[] = [];
  if (!/https?:\/\//i.test(text)) return found;
  const written = new RegExp(WRITTEN);
  for (let match = written.exec(text); match; match = written.exec(text)) {
    const url = addressIn(match[0]);
    const end = match.index + url.length;
    const cutShort = url === match[0] && text[end] === "\u2026";
    if (!cutShort && URL.canParse(url)) found.push({ start: match.index, end, url });
    written.lastIndex = Math.max(end, match.index + 1);
  }
  return found;
}
