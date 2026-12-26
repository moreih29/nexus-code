import { expect, test } from "bun:test";
import { InkTrail } from "../../../../../src/renderer/components/notes/transcript-ink";
import {
  dryInk,
  inkSpans,
  NO_INK,
  writeInk,
} from "../../../../../src/renderer/services/voice/live-ink";

test("a new line takes the words that were just heard, once", () => {
  const trail = new InkTrail();
  trail.leavePartial(dryInk("둘째"), 100);
  expect(trail.takeFor(null, 100)?.text).toBe("둘째");
  expect(trail.takeFor(null, 100)).toBeNull();
});

test("a line that grows adds them to its own", () => {
  const trail = new InkTrail();
  trail.leavePartial(dryInk("둘째"), 100);
  expect(trail.takeFor(dryInk("첫째"), 100)?.text).toBe("첫째 둘째");
});

test("a line drawn again under another speaker goes on from where it was", () => {
  const trail = new InkTrail();
  trail.leaveLine(dryInk("첫째"), 100);
  expect(trail.takeFor(null, 600)?.text).toBe("첫째");
});

test("words left long ago are not taken by a line scrolled into view", () => {
  const trail = new InkTrail();
  trail.leavePartial(dryInk("둘째"), 100);
  trail.leaveLine(dryInk("첫째"), 100);
  expect(trail.takeFor(null, 5000)).toBeNull();
});

test("words still being heard after part of them became a line do not appear again", () => {
  const trail = new InkTrail();
  const words = "받을 수 있지 그럼";
  trail.leavePartial(writeInk(NO_INK, words, { from: 0, sharp: 0, to: words.length }, 0), 2000);
  const alphas = (now: number) =>
    inkSpans(trail.restFor("그럼 다음", now), now).map((span) => [span.text, span.alpha]);
  expect(alphas(2010)).toEqual([
    ["그럼", 0.42],
    [" 다음", 0],
  ]);
  expect(alphas(3000)).toEqual([["그럼 다음", 0]]);
});
