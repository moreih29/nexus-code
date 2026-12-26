import { describe, expect, test } from "bun:test";
import {
  continues,
  type Heard,
  hear,
  NOTHING_HEARD,
  partsOf,
  renameSpeakers,
  settle,
  WAITING_MS,
  withoutStale,
} from "../../../../../src/renderer/services/notes/heard";

const say = (texts: string[], start: Heard = NOTHING_HEARD): Heard =>
  texts.reduce((heard, text) => hear(heard, { text, speaker: "1", startMs: 0 }, 0), start);
const shown = (heard: Heard) => partsOf(heard).map((part) => part.text);

describe("the words of a recording not yet final", () => {
  test("a corrected phrase is still the same part, from where it began", () => {
    const first = hear(NOTHING_HEARD, { text: "거기서 다", speaker: "1", startMs: 100 }, 0);
    const next = hear(first, { text: "거기서 다 들 수", speaker: "1", startMs: 900 }, 0);
    expect(partsOf(next)).toMatchObject([{ id: 0, text: "거기서 다 들 수", startMs: 100 }]);
  });

  test("lines being checked wait in order and leave as they turn final", () => {
    const heard = say(["첫 문장입니다.", "둘째 사람 차례.", "마지막 말"]);
    expect(shown(heard)).toEqual(["첫 문장입니다.", "둘째 사람 차례.", "마지막 말"]);
    const one = settle(heard, "첫 문장이에요. 첫 문장입니다.");
    expect(shown(one)).toEqual(["둘째 사람 차례.", "마지막 말"]);
    expect(shown(settle(one, "둘째 사람 차례예요."))).toEqual(["마지막 말"]);
  });

  test("a line changed beyond recognition takes the place of the oldest one waiting", () => {
    const heard = say(["첫 문장입니다.", "둘째 사람 차례.", "마지막 말"]);
    expect(shown(settle(heard, "전혀 다르게 들림"))).toEqual(["둘째 사람 차례.", "마지막 말"]);
    expect(shown(settle(say(["말하는 중"]), "전혀 다르게 들림"))).toEqual([]);
  });

  test("a lone full stop takes no line away", () => {
    expect(shown(settle(say(["첫 문장입니다.", "둘째"]), "."))).toEqual(["첫 문장입니다."]);
  });

  test("words that were taken back do not stay", () => {
    expect(shown(say(["음 그", "내일"]))).toEqual(["내일"]);
    expect(shown(say(["내일", ""]))).toEqual([]);
  });

  test("a line that never turns final goes after a while", () => {
    const heard = say(["가나다.", "라마"]);
    expect(withoutStale(heard, WAITING_MS - 1)).toBe(heard);
    expect(shown(withoutStale(heard, WAITING_MS))).toEqual(["라마"]);
  });

  test("merged speakers are merged here too", () => {
    const heard = renameSpeakers(say(["가나다.", "라마"]), new Set(["1"]), "2");
    expect(partsOf(heard).map((part) => part.speaker)).toEqual(["2", "2"]);
  });
});

test.each([
  ["안녕", "안녕하세요", true],
  ["거기서 다 들 수 있는", "거기서 받을 수 있는", true],
  ["첫 문장입니다", "다음 사람 말", false],
  ["", "말", false],
])("%s continues as %s: %s", (before, after, same) => {
  expect(continues(before, after)).toBe(same);
});
