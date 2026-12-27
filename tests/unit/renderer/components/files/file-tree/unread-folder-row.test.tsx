import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FileTreeRow } from "../../../../../../src/renderer/components/files/file-tree/row";

function row(unreadReason?: string): string {
  return renderToStaticMarkup(
    <FileTreeRow
      absPath="/repo/locked"
      node={{ type: "dir", name: "locked" }}
      depth={1}
      isExpanded
      isSelected={false}
      unreadReason={unreadReason}
      onClick={() => {}}
    />,
  );
}

test("a folder that could not be read says why instead of looking empty", () => {
  expect(row("Permission denied")).toContain('aria-label="Permission denied"');
  expect(row()).not.toContain('role="img"');
});
