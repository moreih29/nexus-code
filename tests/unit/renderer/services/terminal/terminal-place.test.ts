import { afterEach, beforeEach, expect, test } from "bun:test";
import { openTerminal } from "../../../../../src/renderer/services/terminal/terminal-place";

class FakeElement {
  style = { contentVisibility: "" };
  parentElement: FakeElement | null = null;
  constructor(
    public clientWidth = 0,
    public clientHeight = 0,
  ) {}
  append(child: FakeElement) {
    child.parentElement = this;
  }
  querySelectorAll() {
    return [];
  }
}

const realDocument = globalThis.document;

beforeEach(() => {
  globalThis.document = { createElement: () => new FakeElement() } as unknown as Document;
});

afterEach(() => {
  globalThis.document = realDocument;
});

function opened(width: number, height: number) {
  const container = new FakeElement(width, height);
  const element = new FakeElement();
  const attached: (FakeElement | null)[] = [];
  const term = {
    element: element as unknown as HTMLElement,
    open: (parent: HTMLElement) => (parent as unknown as FakeElement).append(element),
  };
  const place = openTerminal(term, container as unknown as HTMLElement, () =>
    attached.push(element.parentElement),
  );
  return { container, element, attached, place };
}

test("a hidden terminal stays out of the document until its container has a size", () => {
  const { container, element, attached, place } = opened(0, 0);
  place();
  expect(element.parentElement).not.toBe(container);
  expect(attached).toEqual([]);

  Object.assign(container, { clientWidth: 800, clientHeight: 600 });
  place();
  place();
  expect(element.parentElement).toBe(container);
  expect(attached).toEqual([container]);
});

test("a shown terminal opens in its container and rests there once hidden", () => {
  const { container, element, attached, place } = opened(800, 600);
  expect(element.parentElement).toBe(container);

  Object.assign(container, { clientWidth: 0, clientHeight: 0 });
  place();
  expect(element.parentElement).toBe(container);
  expect(element.style.contentVisibility).toBe("hidden");

  Object.assign(container, { clientWidth: 800, clientHeight: 600 });
  place();
  expect(element.style.contentVisibility).toBe("");
  expect(attached).toEqual([]);
});
