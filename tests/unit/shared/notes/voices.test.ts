import { describe, expect, test } from "bun:test";
import {
  GROUP_MIN_MS,
  liveVoice,
  NEIGHBOR_GAP_MS,
  NEW_VOICE_MS,
  nextVoiceKey,
  regroupVoices,
  turnVoice,
  type VoiceSample,
  voiceSums,
} from "../../../../src/shared/notes/voices";

function voice(axis: number, tilt = 0): number[] {
  const v = [0, 0, 0, 0];
  v[axis] = Math.cos(tilt);
  v[(axis + 1) % 4] = Math.sin(tilt);
  return v;
}

let at = 0;
function sample(axis: number, key: string, extra: Partial<VoiceSample> = {}): VoiceSample {
  at += 10_000;
  return { at, ms: 4000, vector: voice(axis, (at % 7) * 0.02), key, ...extra };
}

describe("voices", () => {
  test("takes the next number as a new voice's key", () => {
    expect(nextVoiceKey([])).toBe("1");
    expect(nextVoiceKey(["1", "3", "2.1"])).toBe("2");
  });

  test("gives a line as it comes the nearest voice, a new one, or the fallback", () => {
    const sums = voiceSums([sample(0, "1"), sample(0, "1"), sample(1, "2")]);
    expect(liveVoice(sums, { vector: voice(0), ms: 1000 }, ["1", "2"], null)).toBe("1");
    expect(liveVoice(sums, { vector: voice(2), ms: NEW_VOICE_MS }, ["1", "2"], "2")).toBe("3");
    expect(liveVoice(sums, { vector: voice(2), ms: 1000 }, ["1", "2"], "2")).toBe("2");
    expect(liveVoice(sums, { vector: null, ms: 500 }, ["1", "2"], "1")).toBe("1");
  });

  test.each([
    [undefined, "3"],
    [2, "1"],
    [3, "3"],
  ] as const)("uses the nearest live voice at the selected cap %s", (target, expected) => {
    const sums = voiceSums([sample(0, "1"), sample(1, "2")]);
    expect(
      liveVoice(
        sums,
        { vector: voice(0, 1.3).map((v, i) => (i === 1 ? 0 : v)), ms: 4000 },
        ["1", "2"],
        "2",
        target,
      ),
    ).toBe(expected);
  });

  test.each([
    [2, {}, 2],
    [3, {}, 3],
    [1, { "1": "A", "2": "B", "3": "C" }, 3],
  ] as const)("clusters to %i voices while preserving protected people", (target, names, count) => {
    const samples = [sample(0, "1"), sample(1, "2"), sample(2, "3")];
    const withoutVector = { at: (samples[0] as VoiceSample).at + 1, ms: 200, key: "4" };
    const short = sample(0, "5", { ms: 900 });
    const keys = regroupVoices({
      samples: [...samples, short],
      lines: [...samples, short, withoutVector],
      names,
      target,
    });
    expect(new Set(keys.values()).size).toBe(count);
    if (Object.keys(names).length)
      expect(samples.map((s) => keys.get(s.at))).toEqual(["1", "2", "3"]);
  });

  test("treats the participant count as an upper bound, not a number of voices to reach", () => {
    const samples = [
      sample(0, "1"),
      sample(0, "1"),
      sample(0, "3"),
      sample(0, "3"),
      sample(1, "2"),
      sample(1, "2"),
    ];
    const keys = regroupVoices({ samples, names: {}, target: 3 });
    expect(samples.map((s) => keys.get(s.at))).toEqual(["1", "1", "1", "1", "2", "2"]);
  });

  test("keeps different people apart under a count and folds a tiny stray voice into the nearest", () => {
    const looks = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0.4, 0.92, 0],
    ];
    const people = looks.flatMap((vector, i) =>
      Array.from({ length: 5 }, () => sample(0, String(i + 1), { vector })),
    );
    const stray = sample(3, "4", { vector: [0.3, 0, 0, 0.95] });
    const keys = regroupVoices({ samples: [...people, stray], names: {}, target: 3 });
    expect(people.map((s) => keys.get(s.at))).toEqual(people.map((s) => s.key));
    expect(keys.get(stray.at)).toBe("1");
  });

  test("uses a protected slot for a pinned line without a voice print", () => {
    const samples = [sample(0, "1"), sample(1, "2")];
    const pinned = { at: 1, ms: 150, key: "3", pinned: true };
    const keys = regroupVoices({ samples, lines: [pinned, ...samples], names: {}, target: 2 });
    expect(keys.get(pinned.at)).toBe("3");
    expect(new Set(keys.values()).size).toBe(2);
  });

  test("groups lines whose voices are alike, keeping the key most of them had", () => {
    const samples = [
      sample(0, "1"),
      sample(0, "1"),
      sample(0, "1"),
      sample(0, "2"),
      sample(1, "2"),
      sample(1, "2"),
      sample(1, "1"),
      sample(1, "1"),
      sample(1, "2"),
    ];
    const keys = regroupVoices({ samples, names: {} });
    expect(samples.slice(0, 4).map((s) => keys.get(s.at))).toEqual(["1", "1", "1", "1"]);
    expect(samples.slice(4).map((s) => keys.get(s.at))).toEqual(["2", "2", "2", "2", "2"]);
  });

  test("tells a third voice apart under a key of its own", () => {
    const samples = [
      ...Array.from({ length: 4 }, () => sample(0, "1")),
      ...Array.from({ length: 4 }, () => sample(1, "2")),
      ...Array.from({ length: 4 }, () => sample(2, "2")),
    ];
    const keys = regroupVoices({ samples, names: {} });
    const third = new Set(samples.slice(8).map((s) => keys.get(s.at)));
    expect(third.size).toBe(1);
    expect([...third][0]).toBe("3");
    expect(samples.slice(4, 8).every((s) => keys.get(s.at) === "2")).toBe(true);
  });

  test("never groups lines the user moved to different people, and keeps them where moved", () => {
    const samples = [
      ...Array.from({ length: 4 }, () => sample(0, "1")),
      sample(1, "2", { pinned: true }),
      sample(1, "2"),
      sample(1, "3", { pinned: true }),
      sample(1, "3"),
    ];
    const keys = regroupVoices({ samples, names: {} });
    expect(keys.get((samples[4] as VoiceSample).at)).toBe("2");
    expect(keys.get((samples[6] as VoiceSample).at)).toBe("3");
    const named = regroupVoices({ samples, names: { "2": "지현", "3": "지현" } });
    expect(named.get((samples[4] as VoiceSample).at)).toBe("2");
    expect(named.get((samples[6] as VoiceSample).at)).toBe("3");
  });

  test("lets a few stray lines join the nearest voice, and short lines too", () => {
    const samples = [
      ...Array.from({ length: 5 }, () => sample(0, "1")),
      { at: 900_000, ms: 4000, vector: voice(0, 0.9), key: "4" },
      { at: 910_000, ms: GROUP_MIN_MS - 1, vector: voice(0, 0.2), key: "5" },
    ];
    const keys = regroupVoices({ samples, names: {} });
    expect(keys.get(900_000)).toBe("1");
    expect(keys.get(910_000)).toBe("1");
  });

  test("gives a line too short to print the other voice in the exchange it falls into", () => {
    const heard = [
      { at: 0, ms: 4000, key: "1" },
      { at: 5000, ms: 4000, key: "2" },
      { at: 10_000, ms: 4000, key: "1" },
    ];
    expect(turnVoice(heard, 14_300)).toBe("2");
    expect(turnVoice(heard, 14_000 + NEIGHBOR_GAP_MS + 1)).toBeNull();
    expect(turnVoice(heard.slice(0, 1), 4100)).toBeNull();
    expect(turnVoice([], 0)).toBeNull();
  });

  test("lets lines too short to print follow their neighbors only when asked", () => {
    const samples = [sample(0, "1"), sample(1, "2"), sample(0, "1")];
    const last = samples[2] as VoiceSample;
    const short = { at: last.at + last.ms + 100, ms: 200, key: "1" };
    const lines = [...samples, short];
    expect(regroupVoices({ samples, lines, names: {} }).get(short.at)).toBeUndefined();
    expect(regroupVoices({ samples, lines, names: {}, followTurns: true }).get(short.at)).toBe("2");
  });

  test("merges similar centroids in finished auto grouping and keeps a distinct voice", () => {
    const group = (key: string, similarity: number, noiseAt: number) =>
      Array.from({ length: 4 }, (_, i) => {
        const vector = Array<number>(11).fill(0);
        vector[0] = Math.sqrt(0.7) * similarity;
        vector[1] = Math.sqrt(0.7 * (1 - similarity ** 2));
        vector[noiseAt + i] = Math.sqrt(0.3);
        return sample(0, key, { vector });
      });
    const first = group("1", 1, 2);
    const second = group("2", 0.75, 6);
    const distinct = sample(0, "3", {
      ms: 43_000,
      vector: [...Array<number>(10).fill(0), 1],
    });
    const samples = [...first, ...second, distinct];
    const live = regroupVoices({ samples, names: {} });
    expect(new Set(live.values()).size).toBe(3);
    const belowMin = regroupVoices({ samples, names: {}, minCentroidSpeechMs: 20_000 });
    expect(new Set(belowMin.values()).size).toBe(3);
    const enoughSpeech = regroupVoices({ samples, names: {}, minCentroidSpeechMs: 16_000 });
    expect(new Set(enoughSpeech.values()).size).toBe(2);
    const finished = regroupVoices({ samples, names: {}, followTurns: true });
    expect(new Set(finished.values()).size).toBe(2);
    expect(finished.get(second[0]!.at)).toBe(finished.get(first[0]!.at));
    expect(finished.get(distinct.at)).toBe("3");
    const named = regroupVoices({
      samples,
      names: { "1": "Alex", "2": "Pat" },
      followTurns: true,
    });
    expect(new Set(named.values()).size).toBe(3);
    expect(named.get(second[0]!.at)).toBe("2");
  });

  test("reassigns orphan labels on short lines after auto grouping when anchors exist", () => {
    const first = sample(0, "1", { at: 0, ms: 24_000, vector: [1, 0, 0, 0] });
    const second = sample(1, "2", { at: 50_000, ms: 24_000, vector: [0, 1, 0, 0] });
    const short = sample(2, "3", { at: 30_000, ms: 480, vector: [0.2, 0.1, 0.97, 0] });
    const unprinted = { at: 35_000, ms: 180, key: "4" };
    const pinned = { at: 39_000, ms: 180, key: "5", pinned: true };
    const samples = [first, second, short];
    const lines = [first, short, unprinted, pinned, second];
    const live = regroupVoices({ samples, lines, names: {} });
    expect(live.get(short.at)).toBe("3");
    expect(live.has(unprinted.at)).toBe(false);

    const finished = regroupVoices({ samples, lines, names: {}, followTurns: true });
    expect(finished.get(short.at)).toBe("1");
    expect(finished.get(unprinted.at)).toBe("1");
    expect(finished.get(pinned.at)).toBe("5");

    const noAnchors = regroupVoices({ samples: [short], names: {}, followTurns: true });
    expect(noAnchors.get(short.at)).toBe("3");

    const duringLive = regroupVoices({ samples, lines, names: {}, minCentroidSpeechMs: 20_000 });
    expect(duringLive.get(short.at)).toBe("1");
    expect(duringLive.get(unprinted.at)).toBe("1");
    expect(duringLive.get(pinned.at)).toBe("5");
  });

  test("keeps one long line as a voice of its own rather than a stray", () => {
    const samples = [
      ...Array.from({ length: 5 }, () => sample(0, "1")),
      { at: 900_000, ms: 43_000, vector: [0.35, 0, 0.94, 0], key: "2" },
      { at: 950_000, ms: 4000, vector: [0.35, 0, 0.94, 0], key: "3" },
    ];
    const keys = regroupVoices({ samples, names: {} });
    expect(keys.get(900_000)).toBe("2");
    expect(keys.get(950_000)).toBe("2");
    expect(
      regroupVoices({
        samples: samples.slice(0, 5).concat(samples[6] as VoiceSample),
        names: {},
      }).get(950_000),
    ).toBe("1");
  });
});
