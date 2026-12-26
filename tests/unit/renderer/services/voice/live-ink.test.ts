import { describe, expect, test } from "bun:test";
import {
  APPEAR_MS,
  dryInk,
  FAINT_ALPHA,
  type Ink,
  inkDry,
  inkSpans,
  joinInk,
  type LiveRange,
  NO_INK,
  SHARPEN_MS,
  writeInk,
} from "../../../../../src/renderer/services/voice/live-ink";

const F = FAINT_ALPHA;
const LATER = 10_000;
const heard = (sharp: number, to: number, from = 0): LiveRange => ({ from, sharp, to });
const drawn = (ink: Ink, now: number) => inkSpans(ink, now).map((s) => [s.text, s.alpha]);
const born = (ink: Ink, word: string) => {
  const at = ink.text.indexOf(word);
  return ink.strokes.slice(at, at + word.length).map((s) => s.born);
};

describe("dictated text once it has settled", () => {
  const cases: [string, string, LiveRange, [string, number][]][] = [
    ["is faint while only heard", "안녕 반갑", heard(0, 5), [["안녕 반갑", F]]],
    [
      "is sharp once final, faint after",
      "안녕 반갑",
      heard(3, 5),
      [
        ["안녕 ", 1],
        ["반갑", F],
      ],
    ],
    [
      "keeps typed text around it sharp",
      "a 말 b",
      heard(2, 3, 2),
      [
        ["a ", 1],
        ["말", F],
        [" b", 1],
      ],
    ],
    ["is all sharp once all final", "가나다", heard(3, 3), [["가나다", 1]]],
    [
      "clamps ranges past the text",
      "ab",
      heard(1, 9, 1),
      [
        ["a", 1],
        ["b", F],
      ],
    ],
    ["keeps an emoji whole", "가😀", heard(0, 3), [["가😀", F]]],
  ];
  test.each(cases)("%s", (_name, text, range, spans) => {
    const ink = writeInk(NO_INK, text, range, 0);
    expect(drawn(ink, LATER)).toEqual(spans);
    expect(inkDry(ink, LATER)).toBe(true);
  });
});

describe("dictated text on its way in", () => {
  test("appears letter by letter, and typed text at once", () => {
    const ink = writeInk(NO_INK, "a 가나다", heard(2, 5, 2), 0);
    const alphas = (now: number) =>
      [...ink.text].map((_, i) => {
        const span = inkSpans(ink, now).findLast((s) => s.start <= i);
        return span?.alpha ?? 0;
      });
    expect(alphas(0)).toEqual([1, 1, 0, 0, 0]);
    const [, , first = 0, second = 0, third = 0] = alphas(140);
    expect(first).toBeGreaterThan(second);
    expect(second).toBeGreaterThan(third);
    expect(inkDry(ink, 140)).toBe(false);
  });

  test("lets a long burst in as fast as a short one", () => {
    const text = "가".repeat(200);
    const ink = writeInk(NO_INK, text, heard(0, 200), 0);
    expect(Math.max(...ink.strokes.map((s) => s.born))).toBeLessThanOrEqual(261);
  });

  test("turns sharp slowly once final", () => {
    const faint = writeInk(NO_INK, "가나", heard(0, 2), 0);
    const final = writeInk(faint, "가나", heard(2, 2), LATER);
    expect(drawn(final, LATER)).toEqual([["가나", F]]);
    const half = inkSpans(final, LATER + SHARPEN_MS / 2)[0]?.alpha ?? 0;
    expect(half).toBeGreaterThan(F);
    expect(half).toBeLessThan(1);
    expect(drawn(final, LATER + SHARPEN_MS)).toEqual([["가나", 1]]);
  });
});

describe("text that changes", () => {
  const cases: { name: string; before: string; after: string; kept: string[]; fresh: string[] }[] =
    [
      { name: "grows", before: "안녕 반", after: "안녕 반갑", kept: ["안녕", "반"], fresh: ["갑"] },
      {
        name: "is corrected in the middle while more is said",
        before: "거기서 다 들 수 있는 거",
        after: "거기서 받을 수 있는 거지 그럼",
        kept: ["거기서", "수 있는", "거"],
        fresh: ["받을", "지", "그럼"],
      },
      { name: "gets shorter", before: "음 그 말", after: "말", kept: [], fresh: [] },
    ];
  test.each(cases)("only writes what is new when it $name", ({ before, after, kept, fresh }) => {
    const old = writeInk(NO_INK, before, heard(0, before.length), 0);
    const ink = writeInk(old, after, heard(0, after.length), LATER);
    for (const word of kept) expect(Math.max(...born(ink, word))).toBeLessThan(LATER);
    for (const word of fresh) expect(Math.min(...born(ink, word))).toBeGreaterThan(LATER);
    expect(ink.strokes).toHaveLength(after.length);
    expect(inkDry(ink, LATER + 300 + APPEAR_MS)).toBe(true);
  });
});

describe("a note's line once it is final", () => {
  const all = (text: string) => heard(text.length, text.length);

  test("takes over the words that were heard, and turns them sharp", () => {
    const partial = writeInk(NO_INK, "그럼 다음", heard(0, 5), 0);
    const line = writeInk(joinInk(null, partial), "그럼 다음 주", all("그럼 다음 주"), LATER);
    expect(Math.max(...born(line, "그럼 다음"))).toBeLessThan(LATER);
    expect(Math.min(...born(line, " 주"))).toBeGreaterThan(LATER);
    expect(inkSpans(line, LATER)[0]).toMatchObject({ text: "그럼 다음", alpha: F });
  });

  test("joins the paragraph before it, which stays sharp", () => {
    const partial = writeInk(NO_INK, "둘째", heard(0, 2), 0);
    const before = joinInk(dryInk("첫째 줄."), partial);
    const line = writeInk(before, "첫째 줄. 둘째", all("첫째 줄. 둘째"), LATER);
    expect(drawn(line, LATER)).toEqual([
      ["첫째 줄. ", 1],
      ["둘째", F],
    ]);
    expect(drawn(line, LATER + SHARPEN_MS)).toEqual([["첫째 줄. 둘째", 1]]);
  });

  test("shows a line read later at once", () => {
    expect(drawn(dryInk("지난 줄"), 0)).toEqual([["지난 줄", 1]]);
    expect(inkDry(dryInk("지난 줄"), 0)).toBe(true);
  });
});
