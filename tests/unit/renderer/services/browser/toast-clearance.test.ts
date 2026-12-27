import { describe, expect, test } from "bun:test";
import {
  keepViewsClearOfToasts,
  toastClearance,
} from "../../../../../src/renderer/services/browser/toast-clearance";

const area = { left: 200, right: 1000, top: 100, bottom: 700 };
const toasts = { left: 640, right: 1000, top: 600, bottom: 660 };

describe("toastClearance", () => {
  test("ends the view just above the notice", () => {
    expect(toastClearance(area, toasts)).toBe(108);
  });

  test("leaves a view the notice does not touch, or with no notice", () => {
    expect(toastClearance({ ...area, right: 600 }, toasts)).toBe(0);
    expect(toastClearance({ ...area, bottom: 500 }, toasts)).toBe(0);
    expect(toastClearance(area, null)).toBe(0);
  });

  test("leaves a view too short to make room", () => {
    expect(toastClearance({ ...area, top: 500 }, toasts)).toBe(0);
  });
});

test("a view gets its full height back once the notice is gone", () => {
  const slot = {
    style: { bottom: "" },
    parentElement: { getBoundingClientRect: () => area },
  } as unknown as HTMLElement;
  const notice = { getBoundingClientRect: () => toasts } as unknown as Element;
  keepViewsClearOfToasts([slot], notice);
  expect(slot.style.bottom).toBe("108px");
  keepViewsClearOfToasts([slot], null);
  expect(slot.style.bottom).toBe("");
});
