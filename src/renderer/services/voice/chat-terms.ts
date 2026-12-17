import { MAX_CHAT_TERMS, vocabulary } from "../../../shared/remote/chat-terms";
import type { ChatItem } from "../chat/model";

function visibleProse(text: string): string {
  return text
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, " ")
    .replace(/`[^`\n]*(?:`|$)/gm, " ")
    .split("\n")
    .filter(
      (line) =>
        !/(?:[/\\@_=]|bearer|password|secret|api[ _-]?key|token|authorization|비밀번호|인증키|토큰|연락처)/i.test(
          line,
        ),
    )
    .join("\n");
}

export function chatTerms(items: readonly ChatItem[]): string[] {
  const candidates = new Map<string, number>();
  let replies = 0;
  for (let i = items.length - 1; i >= 0 && replies < 6 && i >= items.length - 100; i--) {
    const item = items[i];
    if (item?.kind !== "assistant") continue;
    let remaining = 8192;
    const seen = new Set<string>();
    for (const block of item.blocks) {
      if (remaining <= 0) break;
      if (block.type !== "text") continue;
      const text = visibleProse(block.text.slice(0, remaining));
      remaining -= block.text.length;
      for (const match of text.matchAll(
        /(?<![\w.-])(?:React Native|Visual Studio Code|VS Code|Gemini Decision 2|DeepSeek Flash|TypeSafe Jev|Jev 1\.16|[a-zA-Z]+(?:\.[a-zA-Z]+)?)(?![\w-]|\.[a-zA-Z0-9])/gi,
      )) {
        const term = vocabulary.get(match[0].toLowerCase());
        if (!term) continue;
        if (seen.has(term)) continue;
        seen.add(term);
        const boost = text.slice(Math.max(0, match.index - 2), match.index) === "**" ? 2 : 1;
        candidates.set(term, (candidates.get(term) ?? 0) + boost / (replies + 1));
      }
    }
    if (remaining < 8192) replies++;
  }
  return [...candidates]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_CHAT_TERMS)
    .map(([term]) => term);
}
