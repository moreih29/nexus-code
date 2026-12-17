import { expect, test } from "bun:test";
import type { AssistantItem } from "../../../../../src/renderer/services/chat/model";
import { chatTerms } from "../../../../../src/renderer/services/voice/chat-terms";

function reply(text: string): AssistantItem {
  return { kind: "assistant", key: "1", messageId: "m", blocks: [{ type: "text", text }] };
}

test("recovers product names before Korean particles without sending chat prose", () => {
  expect(
    chatTerms([
      reply("Soniox는 TypeSafe Jev 대신 **Gemini Decision 2**를 사용해. Jev 1.16도 있어."),
    ]),
  ).toEqual(["Gemini Decision 2", "Soniox", "TypeSafe Jev", "Jev 1.16"]);
});

test("filters tool activity, code, credentials, paths and personal names", () => {
  const a = reply(
    "JaneDoe Alice\n`Soniox`\n\n```ts\nGemini\n```\nhttps://example.com/OpenRouter\nAPI_KEY=DeepSeek\n/Users/Claude\nprivate@React.com\nOpenAI",
  );
  a.blocks.push({ type: "thinking", text: "Swift" }, { type: "tool", toolUseId: "Kotlin" });
  expect(chatTerms([a])).toEqual(["OpenAI"]);
});

test("limits the active chat to six replies and twelve distinct terms", () => {
  expect(chatTerms([reply("Jev"), ...Array.from({ length: 6 }, () => reply("Soniox"))])).toEqual([
    "Soniox",
  ]);
  const terms = chatTerms([
    reply("Gemini DeepSeek Claude Soniox Qwen Codex Jev WebSocket Android React Swift Python Rust"),
    reply("Rust"),
  ]);
  expect(terms).toHaveLength(12);
  expect(terms[0]).toBe("Rust");
  expect(chatTerms([])).toEqual([]);
});
