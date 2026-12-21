import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { watchConsole } from "../../../../../src/main/features/cli/browser/console-log";

test("the console keeps the page's messages and leaves out Electron's own security warnings", () => {
  const contents = new EventEmitter();
  const log = watchConsole(contents as unknown as WebContents, () => 7);
  contents.emit("did-navigate", {}, "http://localhost/a");
  contents.emit("console-message", {
    level: "warning",
    message: "Electron Security Warning (Insecure Content-Security-Policy) This renderer process",
    lineNumber: 0,
    sourceId: "http://localhost/a",
  });
  contents.emit("console-message", {
    level: "error",
    message: "boom",
    lineNumber: 3,
    sourceId: "http://localhost/a",
  });
  expect(log.read(false)).toEqual([
    { at: 7, level: "page", text: "http://localhost/a" },
    { at: 7, level: "error", text: "boom", source: "http://localhost/a:3" },
  ]);
});
