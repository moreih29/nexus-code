import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LineRow, PartialRow } from "../../../../../src/renderer/components/notes/transcript-line";

const line = { speaker: "2", startMs: 1000, endMs: 3000, text: "hello" };

function speakerOf(html: string): string {
  const match = html.match(/<(?:span|button)[^>]*data-testid="transcript-line-speaker"[^>]*>/);
  if (!match) throw new Error("missing speaker label");
  return match[0];
}

function lineRow(undecided: boolean, onSpeaker?: () => void): string {
  return renderToStaticMarkup(
    <LineRow
      rowKey="r:1000"
      recordingId="r"
      line={line}
      name="Speaker 2"
      undecided={undecided}
      color="var(--state-success-fg)"
      marks={[]}
      narrowed={false}
      lit={false}
      onSpeaker={onSpeaker}
      onShowInWhole={() => {}}
    />,
  );
}

test.each([
  ["label", undefined],
  ["menu button", () => {}],
])("an undecided speaker %s is muted and tentative until its voice print settles it", (_kind, onSpeaker) => {
  const pending = speakerOf(lineRow(true, onSpeaker));
  expect(pending).toContain("data-undecided");
  expect(pending).toContain("text-muted-foreground");
  expect(pending).toContain("italic");
  expect(pending).not.toContain("color:");

  const decided = speakerOf(lineRow(false, onSpeaker));
  expect(decided).not.toContain("data-undecided");
  expect(decided).not.toContain("text-muted-foreground");
  expect(decided).not.toContain("italic");
  expect(decided).toContain("color:var(--state-success-fg)");
});

test("a partial line's speaker is shown as undecided while voices are tracked", () => {
  const render = (undecided: boolean) =>
    renderToStaticMarkup(
      <PartialRow name="Speaker 2" undecided={undecided} color="red" text="hel" marks={[]} />,
    );
  const pending = render(true);
  expect(pending).toContain("data-undecided");
  expect(pending).not.toContain("not-italic");
  expect(pending).not.toContain("color:red");
  const decided = render(false);
  expect(decided).not.toContain("data-undecided");
  expect(decided).toContain("not-italic");
  expect(decided).toContain("color:red");
});
