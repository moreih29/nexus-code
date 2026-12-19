export const MAX_CHAT_TERMS = 60;
export function voiceWords(text: string): string[] {
  const words: string[] = [];
  const prose = text.replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, " ").replace(/`[^`\n]*(?:`|$)/gm, " ");
  for (const line of prose.split("\n")) {
    if (
      /[/\\@_=<>]|\b(?:bearer|password|secret|token|api[ -]?key|authorization|private[ -]?key)\b|비밀|인증|연락처|전화번호|이메일|토큰|\d{3}|[\p{L}\d]{32}/iu.test(
        line,
      ) ||
      /^\s*[A-Z][a-z]+[A-Z][a-z]+ [A-Z][a-z]+\s*$/.test(line)
    )
      continue;
    for (const m of line.matchAll(/[\p{L}][\p{L}\p{N}]*(?:[.-][\p{L}\p{N}]+)*/gu)) {
      const token = m[0].replace(
        /([a-zA-Z0-9])(?:에서는|으로는|에서도|으로|에서|에게|까지|처럼|하고|이나|이랑|에는|부터|보다|은|는|이|가|을|를|로|의|에|와|과|도|만|랑|나)$/u,
        "$1",
      );
      if (token.length > 1 && token.length <= 32) words.push(token);
    }
  }
  return words;
}
