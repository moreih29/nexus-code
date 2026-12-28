import { describe, expect, test } from "bun:test";
import { configDescriptionKey } from "../../../../../../src/renderer/services/chat/claude/config";
import en from "../../../../../../src/shared/i18n/locales/en/common.json";
import ko from "../../../../../../src/shared/i18n/locales/ko/common.json";

function said(locale: typeof en, shared: boolean | undefined): string {
  const name = configDescriptionKey(shared).split(".").at(-1);
  return locale.chat.config.description[name as keyof typeof en.chat.config.description];
}

describe("what /config says of whose settings it changes", () => {
  test("shared only when the settings file is the default claude's", () => {
    expect(said(ko, true)).toContain("이 호스트 터미널의 claude와 공유");
    expect(said(en, true)).toContain("shared with claude in this host’s terminal");
  });

  test("this profile only when it has its own", () => {
    expect(said(ko, false)).toBe("Claude Code 자체 설정 · 이 프로필에만 적용");
    expect(said(en, false)).toBe("Claude Code’s own settings · for this profile only");
  });

  test("neither while it is not known", () => {
    expect(said(ko, undefined)).toBe("Claude Code 자체 설정");
    expect(said(en, undefined)).toBe("Claude Code’s own settings");
  });
});
