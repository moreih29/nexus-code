import { expect, test } from "bun:test";
import { withNoteLocation } from "../../../../../src/renderer/services/notes/api";
import { workspaceLocationKey } from "../../../../../src/shared/types/workspace";

test("Windows summary events reach the open note through review and dismissal", () => {
  const location = workspaceLocationKey({ kind: "local", rootPath: "C:/합성 회의 QA/workspace" });
  const received: string[] = [];
  const change = withNoteLocation((e: { locationKey: string; state: string }) => {
    if (e.locationKey === location) received.push(e.state);
  });
  for (const state of ["running", "review", "done"]) {
    change({ locationKey: "local:c:\\합성 회의 QA\\workspace", state });
    change({ locationKey: "local:D:\\합성 회의 QA\\workspace", state });
  }
  expect(received).toEqual(["running", "review", "done"]);
});

test("drive roots match without changing POSIX, SSH, WSL or UNC paths", () => {
  const keys = [
    "local:/a\\b",
    "ssh:user@host:22:/a\\b",
    "wsl:Ubuntu:/a\\b",
    "local:\\\\host\\share",
  ];
  const received: string[] = [];
  const receive = withNoteLocation(({ locationKey }) => received.push(locationKey));
  for (const locationKey of [...keys, "local:c:\\"]) receive({ locationKey });
  expect(received).toEqual([...keys, "local:C:"]);
});
