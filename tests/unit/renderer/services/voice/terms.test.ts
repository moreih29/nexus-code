import { describe, expect, test } from "bun:test";
import {
  addTerms,
  pastedTerms,
  pinnedTerm,
  removeTerm,
  restoredTerm,
  splitTerms,
  withoutAutoTerms,
  withoutTerm,
} from "../../../../../src/renderer/services/voice/terms";
import { AppStateSchema } from "../../../../../src/shared/types/app-state";

describe("the terms the user types", () => {
  test("split at commas and line breaks, trimmed, the empty ones out", () => {
    expect(splitTerms("Soniox")).toEqual(["Soniox"]);
    expect(splitTerms(" Soniox ,  Tauri,,\nZustand\r\nbun ")).toEqual([
      "Soniox",
      "Tauri",
      "Zustand",
      "bun",
    ]);
    expect(splitTerms("깃허브，리액트、타입스크립트")).toEqual([
      "깃허브",
      "리액트",
      "타입스크립트",
    ]);
    expect(splitTerms(" , \n ")).toEqual([]);
  });

  test("a term keeps its inner spaces", () => {
    expect(splitTerms("Visual Studio Code, pull request")).toEqual([
      "Visual Studio Code",
      "pull request",
    ]);
  });
});

describe("adding terms to the list", () => {
  test("go after it, each once whatever its case", () => {
    expect(addTerms(["Soniox"], "tauri, SONIOX, Tauri, bun")).toEqual({
      status: "ok",
      terms: ["Soniox", "tauri", "bun"],
    });
  });

  test("nothing new is none", () => {
    expect(addTerms(["Soniox"], "  ")).toEqual({ status: "none" });
    expect(addTerms(["Soniox"], "soniox")).toEqual({ status: "none" });
  });

  test("a term over 80 characters adds nothing", () => {
    expect(addTerms([], `ok, ${"x".repeat(81)}`)).toEqual({ status: "too-long" });
    expect(addTerms([], "x".repeat(80))).toEqual({ status: "ok", terms: ["x".repeat(80)] });
  });

  test("more than 300 in all adds nothing", () => {
    const list = Array.from({ length: 299 }, (_, i) => `t${i}`);
    expect(addTerms(list, "a")).toMatchObject({ status: "ok" });
    expect(addTerms(list, "a, b")).toEqual({ status: "too-many" });
  });

  test("removing one leaves the rest in order", () => {
    expect(removeTerm(["a", "b", "c"], "b")).toEqual(["a", "c"]);
    expect(removeTerm(["a"], "z")).toEqual(["a"]);
  });
});

describe("a list pasted into the one-line field", () => {
  test("keeps each line a term of its own", () => {
    expect(pastedTerms("Soniox\nTauri\r\n\r\n bun \r")).toBe("Soniox, Tauri, bun");
    expect(splitTerms(pastedTerms("a\nb, c"))).toEqual(["a", "b", "c"]);
  });
});

describe("auto terms", () => {
  const list = {
    terms: ["Mine", "Zustand", "biome"],
    auto: [
      { term: "Zustand", addedAt: 1, lastSeenAt: 2, hits: 2 },
      { term: "biome", addedAt: 1, lastSeenAt: 2, hits: 3 },
    ],
    excluded: ["pnpm"],
  };

  test("removing an auto term excludes it; removing your own does not", () => {
    expect(withoutTerm(list, "Zustand")).toEqual({
      terms: ["Mine", "biome"],
      auto: [list.auto[1]],
      excluded: ["pnpm", "Zustand"],
    });
    expect(withoutTerm(list, "Mine").excluded).toEqual(["pnpm"]);
  });

  test("pinning keeps the term as your own", () => {
    expect(pinnedTerm(list, "biome")).toEqual({ ...list, auto: [list.auto[0]] });
  });

  test("removing all auto terms excludes them, and restoring takes one back", () => {
    const cleared = withoutAutoTerms(list);
    expect(cleared).toEqual({ terms: ["Mine"], auto: [], excluded: ["pnpm", "Zustand", "biome"] });
    expect(restoredTerm(cleared, "Zustand").excluded).toEqual(["pnpm", "biome"]);
  });
});

test("legacy collection preferences are discarded independently of voice input settings", () => {
  const state = AppStateSchema.parse({
    voiceTermCollect: true,
    voiceCollectAgent: {},
    voiceChatTerms: false,
    voiceDecision2: false,
    voiceSendNames: true,
    voiceLanguage: "multi",
  });
  expect(state).not.toHaveProperty("voiceTermCollect");
  expect(state).not.toHaveProperty("voiceCollectAgent");
  expect(state).not.toHaveProperty("voiceChatTerms");
  expect(state.voiceLanguage).toBe("multi");
  expect(state).not.toHaveProperty("voiceDecision2");
  expect(state).not.toHaveProperty("voiceSendNames");
});
