export function visibleFormatChars(text: string): string {
  return text.replace(
    /\p{Cf}/gu,
    (char) => `<U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}>`,
  );
}
