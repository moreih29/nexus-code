export function pairsText(pairs: Record<string, string> | undefined, separator: string): string {
  return Object.entries(pairs ?? {})
    .map(([name, value]) => name + separator + value)
    .join("\n");
}

export function parsePairs(text: string, separator: ":" | "="): Record<string, string> | null {
  const pairs: [string, string][] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const at = line.indexOf(separator);
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (at < 1 || !name || name.length > 128 || value.length > 4096) return null;
    if (separator === ":") {
      try {
        new Headers([[name, value]]);
      } catch {
        return null;
      }
    }
    const fold = (text: string) => (separator === ":" ? text.toLowerCase() : text);
    if (pairs.some(([seen]) => fold(seen) === fold(name))) return null;
    pairs.push([name, value]);
  }
  return Object.fromEntries(pairs);
}
