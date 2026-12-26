import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  keepScrollPlace,
  readScrollPlace,
  restoreScrollPlace,
} from "../../../../src/renderer/utils/scroll-place";
import { withTestDom } from "../../../helpers/test-dom";

const VIEW_PX = 100;

const styleOf = globalThis.getComputedStyle;
beforeAll(() => {
  globalThis.getComputedStyle = ((el: HTMLElement) => ({
    display: el.style.display,
  })) as typeof getComputedStyle;
});
afterAll(() => {
  globalThis.getComputedStyle = styleOf;
});

function scrollEvent(): Event {
  const event = document.createEvent("Event");
  event.initEvent("scroll", false, false);
  return event;
}

const box = (top: number, width: number, height: number) =>
  ({ top, bottom: top + height, width, height }) as DOMRect;

function scroller(heights: number[]) {
  const view = document.createElement("div");
  document.body.appendChild(view);
  const shape = { width: 400, heights };
  let top = 0;
  const total = () => shape.heights.reduce((sum, height) => sum + height, 0);
  const viewHeight = () => (shape.width === 0 ? 0 : VIEW_PX);
  Object.defineProperties(view, {
    clientHeight: { get: viewHeight },
    clientWidth: { get: () => shape.width },
    scrollHeight: { get: total },
    scrollTop: {
      get: () => top,
      set: (next: number) => {
        top = Math.max(0, Math.min(next, total() - viewHeight()));
      },
    },
  });
  view.getBoundingClientRect = () => box(0, shape.width, viewHeight());
  for (const index of heights.keys()) {
    const block = document.createElement("p");
    block.style.display = "block";
    block.getBoundingClientRect = () => {
      const before = shape.heights.slice(0, index).reduce((sum, height) => sum + height, 0);
      return box(before - top, shape.width, shape.heights[index] ?? 0);
    };
    view.appendChild(block);
  }
  return { view, shape };
}

test("the block being read stays at the top after its text wraps again", async () => {
  await withTestDom(async () => {
    const { view, shape } = scroller([200, 200, 200]);
    view.scrollTop = 250;
    const place = readScrollPlace(view);
    shape.heights = [100, 100, 100];
    if (place) restoreScrollPlace(place);
    expect(view.scrollTop).toBe(125);
  });
});

test("a view at its end stays at its end, and one at its start at its start", async () => {
  await withTestDom(async () => {
    const { view, shape } = scroller([200, 200]);
    view.scrollTop = 300;
    const end = readScrollPlace(view);
    shape.heights = [400, 400];
    if (end) restoreScrollPlace(end);
    expect(view.scrollTop).toBe(700);
    view.scrollTop = 0;
    const start = readScrollPlace(view);
    shape.heights = [50, 400];
    if (start) restoreScrollPlace(start);
    expect(view.scrollTop).toBe(0);
  });
});

test("a view without a size has no place to read", async () => {
  await withTestDom(async () => {
    const { view, shape } = scroller([200, 200]);
    shape.width = 0;
    expect(readScrollPlace(view)).toBeNull();
  });
});

test("a kept place is not replaced by a scroll the new width caused", async () => {
  await withTestDom(async () => {
    const { view, shape } = scroller([200, 200, 200]);
    const kept = keepScrollPlace(view);
    view.scrollTop = 250;
    view.dispatchEvent(scrollEvent());
    shape.width = 200;
    view.scrollTop = 10;
    view.dispatchEvent(scrollEvent());
    kept.change(() => {
      shape.heights = [100, 100, 100];
    });
    expect(view.scrollTop).toBe(125);
    kept.stop();
  });
});
