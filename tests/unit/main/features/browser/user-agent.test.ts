import { describe, expect, mock, test } from "bun:test";

const app = {
  userAgentFallback:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) NexusCode/0.53.0 Chrome/156.0.8078.49 Electron/45.1.0 Safari/537.36",
};
mock.module("electron", () => ({ app }));

const { browserUserAgent, keepAppUserAgent } = await import(
  "../../../../../src/main/features/browser/user-agent"
);

const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.49 Safari/537.36";

describe("browserUserAgent", () => {
  test("drops the app and Electron tokens so sites see plain Chrome", () => {
    expect(browserUserAgent(app.userAgentFallback)).toBe(CHROME);
  });

  test("leaves a plain Chrome user agent as it is", () => {
    expect(browserUserAgent(CHROME)).toBe(CHROME);
  });
});

describe("keepAppUserAgent", () => {
  test("the app window keeps its user agent while every other page presents as Chrome", () => {
    const original = app.userAgentFallback;
    const set: string[] = [];
    const contents = { setUserAgent: (value: string) => set.push(value) };

    keepAppUserAgent(contents as never);
    keepAppUserAgent(contents as never);

    expect(set).toEqual([original, original]);
    expect(app.userAgentFallback).toBe(CHROME);
  });
});
