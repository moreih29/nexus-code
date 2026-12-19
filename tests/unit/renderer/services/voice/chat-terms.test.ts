import { expect, test } from "bun:test";
import type { AssistantItem } from "../../../../../src/renderer/services/chat/model";
import { chatTerms } from "../../../../../src/renderer/services/voice/chat-terms";

function reply(text: string): AssistantItem {
  return { kind: "assistant", key: "1", messageId: "m", blocks: [{ type: "text", text }] };
}

test("collects previously unseen multilingual terms without a product dictionary", () => {
  expect(chatTerms([reply("Epoch를 루미벡타 QubitFlux는")])).toEqual([
    "Epoch",
    "루미벡타",
    "QubitFlux",
  ]);
});

test("filters tool activity, code, credentials, paths and personal names", () => {
  const a = reply(
    "JaneDoe Alice\n`Soniox`\n\n```ts\nGemini\n```\nhttps://example.com/OpenRouter\nAPI_KEY=DeepSeek\n/Users/Claude\nprivate@React.com\nOpenAI",
  );
  a.blocks.push({ type: "thinking", text: "Swift" }, { type: "tool", toolUseId: "Kotlin" });
  expect(chatTerms([a])).toEqual(["OpenAI"]);
});

test("limits the active chat to six replies and sixty distinct terms", () => {
  expect(chatTerms([reply("Jev"), ...Array.from({ length: 6 }, () => reply("Soniox"))])).toEqual([
    "Soniox",
  ]);
  const terms = chatTerms([
    reply("Gemini DeepSeek Claude Soniox Qwen Codex Jev WebSocket Android React Swift Python Rust"),
    reply("Rust"),
  ]);
  expect(terms).toHaveLength(13);
  expect(terms[0]).toBe("Rust");
  expect(chatTerms([])).toEqual([]);
});
