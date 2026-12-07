import { expect, test } from "bun:test";
import i18next from "i18next";
import { consentDetailsOf } from "../../../../src/shared/cli/consent-copy";
import { visibleFormatChars } from "../../../../src/shared/util/visible-format-chars";

const RLO = "‮";

test("format characters are named where they stand, and other text is left as it is", () => {
  expect(visibleFormatChars(`rm -rf ${RLO}txt.exe`)).toBe("rm -rf <U+202E>txt.exe");
  expect(visibleFormatChars("a​b⁦c\u{E0041}")).toBe("a<U+200B>b<U+2066>c<U+E0041>");
  expect(visibleFormatChars("한글 é 👍🏽")).toBe("한글 é 👍🏽");
});

test("a consent's detail and body show the format characters they carry", () => {
  const t = i18next.getFixedT("en", "settings");
  const copy = consentDetailsOf(t, {
    kind: "terminalInput",
    detail: `dev${RLO}`,
    body: `echo safe ${RLO}; rm -rf ~`,
  } as never);
  expect(copy.detail).toBe("dev<U+202E>");
  expect(copy.body).toBe("echo safe <U+202E>; rm -rf ~");
});
