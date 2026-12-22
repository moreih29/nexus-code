import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import {
  answerLeave,
  attemptLeave,
  guardLeaving,
  leaveAsk,
  onLeaveAsk,
} from "../../../../../src/main/features/browser/leave-guard";

function guarded() {
  const page = Object.assign(new EventEmitter(), { getURL: () => "https://example.com/form" });
  const contents = page as unknown as WebContents;
  guardLeaving(contents);
  const unload = () => {
    let leaves = false;
    page.emit("will-prevent-unload", {
      preventDefault: () => {
        leaves = true;
      },
    });
    return leaves;
  };
  const started = () =>
    page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  return { contents, unload, started };
}

test("a page that asks stays, and leaving it repeats what was tried", () => {
  const { contents, unload, started } = guarded();
  const tries: boolean[] = [];
  const go = () => {
    attemptLeave(contents, go);
    tries.push(unload());
  };
  go();
  expect(leaveAsk(contents)?.url).toBe("https://example.com/form");
  answerLeave(contents, true);
  expect(tries).toEqual([false, true]);
  started();
  expect(leaveAsk(contents)).toBeUndefined();
  expect(unload()).toBe(false);
});

test("staying forgets the question, and an unknown way out is let through once", () => {
  const { contents, unload } = guarded();
  unload();
  answerLeave(contents, false);
  expect(leaveAsk(contents)).toBeUndefined();
  expect(unload()).toBe(false);
  expect(leaveAsk(contents)?.retry).toBeUndefined();
  answerLeave(contents, true);
  expect(unload()).toBe(true);
  expect(unload()).toBe(false);
});

test("listeners hear the question and its end", () => {
  const { contents, unload, started } = guarded();
  const heard: boolean[] = [];
  onLeaveAsk(contents, (ask) => heard.push(ask !== null));
  unload();
  started();
  expect(heard).toEqual([true, false]);
});
