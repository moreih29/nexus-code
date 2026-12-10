import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseCollect } from "../../../../../src/main/features/voice-terms/analyze";
import { VoiceTermCollector } from "../../../../../src/main/features/voice-terms/collector";
import {
  mergeCandidates,
  nextVoiceTerms,
} from "../../../../../src/main/features/voice-terms/merge";
import type { AgentProfile } from "../../../../../src/shared/agent-profiles/profiles";
import type { SetVoiceTermsArgs, VoiceTermList } from "../../../../../src/shared/remote/voice";

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function answer(fixes: unknown[]) {
  return {
    code: 0,
    stdout: JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      structured_output: { fixes },
    }),
    stderr: "",
  };
}

const pairs = [
  { at: NOW - 2000, heard: "주스탠드 스토어 쓰자", sent: "Zustand 스토어 쓰자" },
  { at: NOW - 1000, heard: "바이옴 돌려", sent: "biome 돌려" },
];

test("only fixes whose term is in the sent text and not already heard are kept", () => {
  const parsed = parseCollect(
    answer([
      { pair: 1, heard: "주스탠드", term: "Zustand" },
      { pair: 1, heard: "주스탠드", term: "Zustand" },
      { pair: 2, heard: "바이옴", term: "Biome" },
      { pair: 2, heard: "돌려", term: "돌려" },
      { pair: 9, heard: "x", term: "Ghost" },
    ]),
    pairs,
  );
  expect(parsed).toEqual({ found: [{ term: "Zustand", at: NOW - 2000 }] });
});

test("a term is added after two corrections, and excluded terms stay out", () => {
  let candidates = mergeCandidates([], [{ term: "Zustand", at: NOW - DAY }], NOW);
  const list: VoiceTermList = { terms: ["NexusCode"], auto: [], excluded: ["pnpm"] };
  expect(nextVoiceTerms(list, candidates, () => undefined, NOW)).toBeNull();
  candidates = mergeCandidates(
    candidates,
    [
      { term: "zustand", at: NOW },
      { term: "pnpm", at: NOW },
      { term: "pnpm", at: NOW },
    ],
    NOW,
  );
  const next = nextVoiceTerms(list, candidates, () => undefined, NOW);
  expect(next?.terms).toEqual(["NexusCode", "Zustand"]);
  expect(next?.auto).toEqual([{ term: "Zustand", addedAt: NOW, lastSeenAt: NOW, hits: 2 }]);
  expect(next?.added).toEqual(["Zustand"]);
});

test("an auto term unused for 30 days drops out, and one still used stays", () => {
  const old = NOW - 31 * DAY;
  const list: VoiceTermList = {
    terms: ["Zustand", "biome", "Mine"],
    auto: [
      { term: "Zustand", addedAt: old, lastSeenAt: old, hits: 2 },
      { term: "biome", addedAt: old, lastSeenAt: old, hits: 3 },
    ],
    excluded: [],
  };
  const next = nextVoiceTerms(list, [], (term) => (term === "biome" ? NOW - DAY : undefined), NOW);
  expect(next?.terms).toEqual(["biome", "Mine"]);
  expect(next?.auto).toEqual([{ term: "biome", addedAt: old, lastSeenAt: NOW - DAY, hits: 3 }]);
});

async function collector(saved: SetVoiceTermsArgs[], enabled = true) {
  const dir = await mkdtemp(path.join(tmpdir(), "voice-collect-"));
  dirs.push(dir);
  let list: VoiceTermList = { terms: [], auto: [], excluded: [] };
  const runs: string[] = [];
  const c = new VoiceTermCollector({
    userData: dir,
    enabled: () => enabled,
    settings: () => ({ enabled: false, agent: "claude", model: "haiku" }),
    profile: (id) => ({ id, agent: "claude" }) as AgentProfile,
    claude: async ({ stdin, args }) => {
      runs.push(stdin);
      expect(args(false)).toContain("haiku");
      return answer([{ pair: 1, heard: "주스탠드", term: "Zustand" }]);
    },
    signedIn: () => true,
    list: async () => list,
    save: async (next) => {
      saved.push(next);
      list = { terms: next.terms, auto: next.auto ?? [], excluded: next.excluded ?? [] };
      return list;
    },
    now: () => NOW,
  });
  return { c, runs };
}

test("the collector analyzes new pairs once and adds a term seen twice", async () => {
  const saved: SetVoiceTermsArgs[] = [];
  const { c, runs } = await collector(saved);
  await c.record("주스탠드 쓰자", "Zustand 쓰자");
  await c.record("그대로", "그대로");
  expect((await c.status()).pending).toBe(1);
  expect((await c.run()).lastRun).toEqual({ at: NOW, added: 0 });
  expect(runs).toHaveLength(1);
  expect(await c.run()).toMatchObject({ pending: 0 });
  expect(runs).toHaveLength(1);
  await c.record("주스탠드 다시", "Zustand 다시");
  expect((await c.run()).lastRun).toEqual({ at: NOW, added: 1 });
  expect(saved.at(-1)?.terms).toEqual(["Zustand"]);
  c.dispose();
});

test("nothing is kept while collection is off", async () => {
  const saved: SetVoiceTermsArgs[] = [];
  const { c } = await collector(saved, false);
  await c.record("주스탠드", "Zustand");
  expect((await c.status()).pending).toBe(0);
  c.dispose();
});
