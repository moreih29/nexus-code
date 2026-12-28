import { expect, test } from "bun:test";
import { restWhileHidden } from "../../../../../src/renderer/services/terminal/rest-while-hidden";

function terminalElement() {
  const styles = [{ media: "" }, { media: "" }];
  const element = {
    style: { contentVisibility: "" },
    searches: 0,
    querySelectorAll(selector: string) {
      expect(selector).toBe("style");
      element.searches++;
      return styles;
    },
  };
  return { element, styles, rest: (width: number, height: number) => rest(element, width, height) };
}

function rest(element: unknown, clientWidth: number, clientHeight: number) {
  restWhileHidden(element as HTMLElement, { clientWidth, clientHeight });
}

test("a hidden terminal's styles and contents cost nothing until it is shown", () => {
  const { element, styles, rest } = terminalElement();
  rest(0, 0);
  expect(element.style.contentVisibility).toBe("hidden");
  expect(styles.map((style) => style.media)).toEqual(["not all", "not all"]);
  rest(800, 600);
  expect(element.style.contentVisibility).toBe("");
  expect(styles.map((style) => style.media)).toEqual(["", ""]);
});

test("a shown terminal's styles are left alone while its size changes", () => {
  const { element, rest } = terminalElement();
  rest(800, 600);
  rest(700, 600);
  expect(element.searches).toBe(0);
});

test("a terminal that is not open yet is skipped", () => {
  expect(() => rest(undefined, 0, 0)).not.toThrow();
});
