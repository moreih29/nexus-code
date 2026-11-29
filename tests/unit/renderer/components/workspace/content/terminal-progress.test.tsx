import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ProgressRing,
  progressLabel,
  TerminalProgressEdge,
} from "../../../../../../src/renderer/components/workspace/content/terminal-progress";
import ko from "../../../../../../src/shared/i18n/locales/ko/common.json";

const t = ((key: string, options?: { percent?: number }) => {
  const progress = ko.terminal.progress as Record<string, string>;
  const text = progress[key.replace("terminal.progress.", "")] ?? key;
  return text.replace("{{percent}}", String(options?.percent ?? ""));
}) as unknown as TFunction;

describe("terminal progress", () => {
  test("labels each state", () => {
    expect(progressLabel(t, { state: "normal", percent: 37 })).toBe("진행 37%");
    expect(progressLabel(t, { state: "indeterminate", percent: null })).toBe("진행 중");
    expect(progressLabel(t, { state: "error", percent: 80 })).toBe("오류 · 80%");
    expect(progressLabel(t, { state: "paused", percent: null })).toBe("일시 정지");
  });

  test("the ring fills by percent and spins when the percent is unknown", () => {
    const at = renderToStaticMarkup(
      <ProgressRing progress={{ state: "normal", percent: 50 }} label="진행 50%" />,
    );
    expect(at).toContain('aria-label="진행 50%"');
    expect(at).toContain("<title>진행 50%</title>");
    expect(at).not.toContain("animate-spin");
    const dash = at.match(/stroke-dasharray="([\d.]+) ([\d.]+)"/);
    expect(Number(dash?.[1]) / Number(dash?.[2])).toBeCloseTo(0.5);
    const busy = renderToStaticMarkup(
      <ProgressRing progress={{ state: "indeterminate", percent: null }} label="진행 중" />,
    );
    expect(busy).toContain("animate-spin");
  });

  test("the edge spans the percent and takes the state's color", () => {
    const normal = renderToStaticMarkup(
      <TerminalProgressEdge progress={{ state: "normal", percent: 37 }} />,
    );
    expect(normal).toContain("width:37%");
    expect(normal).toContain("var(--state-selected-indicator)");
    const error = renderToStaticMarkup(
      <TerminalProgressEdge progress={{ state: "error", percent: null }} />,
    );
    expect(error).toContain("width:100%");
    expect(error).toContain("var(--destructive)");
  });
});
