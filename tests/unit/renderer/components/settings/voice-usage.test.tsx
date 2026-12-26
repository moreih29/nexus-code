import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceUsageMeters } from "../../../../../src/renderer/components/settings/panels/remote-voice-group";

const usage = { period: "2026-12", usedSeconds: 60, limitSeconds: 72000 };

test("the account's tier is beside the usage, one the app does not know by its own name", () => {
  const shown = (tier?: string) =>
    renderToStaticMarkup(<VoiceUsageMeters usage={{ ...usage, ...(tier ? { tier } : {}) }} />);
  expect(shown("pro")).toContain(">Pro</span>");
  expect(shown("team")).toContain(">Team</span>");
  expect(shown()).not.toContain("rounded-full border");
});
