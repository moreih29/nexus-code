import { afterEach, beforeEach, expect, test } from "bun:test";
import { openTerminal } from "../../../../../src/renderer/services/terminal/terminal-place";

class FakeElement {
  style = { contentVisibility: "" };
  parentElement: FakeElement | null = null;
  rows = { style: { letterSpacing: "" } };
  constructor(
    public clientWidth = 0,
    public clientHeight = 0,
  ) {}
  append(child: FakeElement) {
    child.parentElement = this;
  }
  querySelector() {
    return this.rows;
  }
  querySelectorAll() {
    return [];
  }
}

const HIDDEN = { clientWidth: 0, clientHeight: 0 };
const SHOWN = { clientWidth: 800, clientHeight: 600 };
const realDocument = globalThis.document;

beforeEach(() => {
  globalThis.document = { createElement: () => new FakeElement() } as unknown as Document;
});

afterEach(() => {
  globalThis.document = realDocument;
});

function opened(size: typeof SHOWN) {
  const container = new FakeElement(size.clientWidth, size.clientHeight);
  const element = new FakeElement();
  const measured: string[] = [];
  const measure = () => {
    const hidden =
      element.parentElement !== container ||
      container.clientWidth === 0 ||
      element.style.contentVisibility === "hidden";
    element.rows.style.letterSpacing = hidden ? "9.6px" : "0.006px";
    measured.push(element.rows.style.letterSpacing);
  };
  let linkHandler = { activate: () => {} };
  const term = {
    element: element as unknown as HTMLElement,
    open: (parent: HTMLElement) => {
      (parent as unknown as FakeElement).append(element);
      measure();
    },
    options: {
      get linkHandler() {
        return linkHandler;
      },
      set linkHandler(next) {
        if (next === linkHandler) return;
        linkHandler = next;
        measure();
      },
    },
  };
  const place = openTerminal(
    term as unknown as Parameters<typeof openTerminal>[0],
    container as unknown as HTMLElement,
  );
  const resize = (next: typeof SHOWN) => {
    Object.assign(container, next);
    place();
    place();
  };
  return { container, element, measured, measure, resize };
}

test("a hidden terminal stays out of the document until its container has a size", () => {
  const { container, element, resize } = opened(HIDDEN);
  resize(HIDDEN);
  expect(element.parentElement).not.toBe(container);
  resize(SHOWN);
  expect(element.parentElement).toBe(container);
});

test("a terminal that opened hidden measures its letters once, when first shown", () => {
  const { measured, resize } = opened(HIDDEN);
  resize(SHOWN);
  resize(HIDDEN);
  resize(SHOWN);
  expect(measured).toEqual(["9.6px", "0.006px"]);
});

test("a terminal whose letters were measured while it was hidden measures them again", () => {
  const { measured, measure, resize } = opened(SHOWN);
  resize(HIDDEN);
  measure();
  resize(SHOWN);
  resize(HIDDEN);
  resize(SHOWN);
  expect(measured).toEqual(["0.006px", "9.6px", "0.006px"]);
});

test("a shown terminal opens in its container and rests there once hidden", () => {
  const { container, element, measured, resize } = opened(SHOWN);
  resize(HIDDEN);
  expect(element.parentElement).toBe(container);
  expect(element.style.contentVisibility).toBe("hidden");
  resize(SHOWN);
  expect(element.style.contentVisibility).toBe("");
  expect(measured).toEqual(["0.006px"]);
});
