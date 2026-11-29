const MIN_SECTION_CHARS = 2000;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const SECTION_START = /^[\p{L}#]/u;

interface OpenFence {
  mark: string;
  length: number;
}

function nextFence(open: OpenFence | null, line: string): OpenFence | null {
  const found = FENCE.exec(line);
  if (!found) return open;
  const [, run, rest] = found;
  const mark = run[0];
  if (open === null) {
    return mark === "`" && rest.includes("`") ? null : { mark, length: run.length };
  }
  const closes = mark === open.mark && run.length >= open.length && rest.trim() === "";
  return closes ? null : open;
}

export function markdownSections(text: string): string[] {
  if (text.length < MIN_SECTION_CHARS * 2) return [text];
  const sections: string[] = [];
  let sectionStart = 0;
  let lineStart = 0;
  let fence: OpenFence | null = null;
  let afterBlank = false;
  while (lineStart < text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    const wasOpen = fence !== null;
    fence = nextFence(fence, line);
    if (
      !wasOpen &&
      fence === null &&
      afterBlank &&
      lineStart - sectionStart >= MIN_SECTION_CHARS &&
      SECTION_START.test(line)
    ) {
      sections.push(text.slice(sectionStart, lineStart));
      sectionStart = lineStart;
    }
    afterBlank = !wasOpen && fence === null && line.trim() === "";
    lineStart = lineEnd + 1;
  }
  sections.push(text.slice(sectionStart));
  return sections;
}
