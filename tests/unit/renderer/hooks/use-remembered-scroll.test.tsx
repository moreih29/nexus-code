import { afterAll, beforeAll, expect, test } from "bun:test";
import { act, useLayoutEffect, useRef } from "react";
import { useRememberedScroll } from "../../../../src/renderer/hooks/use-remembered-scroll";
import { withTestDom } from "../../../helpers/test-dom";

const original = globalThis.MutationObserver;
let changed = () => {};
beforeAll(() => {
  globalThis.MutationObserver = class {
    constructor(callback: () => void) {
      changed = callback;
    }
    observe() {}
    disconnect() {
      changed = () => {};
    }
    takeRecords() {
      return [];
    }
  } as unknown as typeof MutationObserver;
});
afterAll(() => {
  globalThis.MutationObserver = original;
});

const list = { height: 1000 };

function List() {
  const ref = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (ref.current) giveSize(ref.current);
  }, []);
  return <ul ref={ref} />;
}

function giveSize(el: HTMLElement) {
  Object.defineProperties(el, {
    scrollHeight: { configurable: true, get: () => list.height },
    clientHeight: { configurable: true, value: 100 },
    scrollTop: { configurable: true, writable: true, value: 0 },
  });
}

function Panel({ mode }: { mode: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useRememberedScroll(ref, mode);
  return (
    <div ref={ref}>
      <List key={mode} />
    </div>
  );
}

function scrollTo(view: HTMLElement, top: number) {
  view.scrollTop = top;
  const event = document.createEvent("Event");
  event.initEvent("scroll", false, false);
  view.dispatchEvent(event);
}

test("a view shown again is where it was, also when its rows come later", async () => {
  await withTestDom(async (host, root) => {
    const shown = () => host.querySelector("ul") as HTMLElement;
    const show = (mode: string) => act(async () => root.render(<Panel mode={mode} />));
    list.height = 1000;
    await show("tree");
    scrollTo(shown(), 400);
    await show("git");
    expect(shown().scrollTop).toBe(0);
    await show("tree");
    expect(shown().scrollTop).toBe(400);
    await show("git");
    list.height = 100;
    await show("tree");
    expect(shown().scrollTop).toBe(0);
    list.height = 1000;
    act(changed);
    expect(shown().scrollTop).toBe(400);
  });
});
