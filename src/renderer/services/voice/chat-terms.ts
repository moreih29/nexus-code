import { MAX_CHAT_TERMS, voiceWords } from "../../../shared/remote/chat-terms";
import type { ChatItem } from "../chat/model";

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
      const words = voiceWords(block.text.slice(0, remaining));
      remaining -= block.text.length;
      for (const term of words) {
        if (seen.has(term)) continue;
        seen.add(term);
        const boost = block.text.includes(`**${term}**`) ? 2 : 1;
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
