import { expect, test } from "bun:test";
import { CONTAINS, DESCRIBE } from "../../../../../src/main/features/cli/browser/driver-support";

const run = (source: string, self: unknown, ...args: unknown[]) =>
  (new Function(`return (${source})`)() as (...a: unknown[]) => unknown).apply(self, args);

const parent = { nodeType: 1, localName: "div", id: "p", className: "" };
const button = { nodeType: 1, localName: "button", id: "a", className: "x", parentNode: parent };
const after = (element: unknown) => ({ type: "::after", element });

test("a pseudo-element counts as the element it belongs to", () => {
  expect(run(CONTAINS, button, after(button))).toBe(true);
  expect(run(CONTAINS, button, after(parent))).toBe(false);
  expect(run(CONTAINS, parent, after(button))).toBe(true);
});

test("a pseudo-element that covers something is named", () => {
  expect(run(DESCRIBE, after(parent))).toBe("<div#p>::after");
  expect(run(DESCRIBE, button)).toBe("<button#a.x>");
  expect(run(DESCRIBE, {})).toBe("something");
});
