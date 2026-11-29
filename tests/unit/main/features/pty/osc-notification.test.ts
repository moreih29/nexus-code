import { describe, expect, mock, test } from "bun:test";
import {
  extractOscNotifications,
  OscNotificationDispatcher,
} from "../../../../../src/main/features/pty/osc-notification";

describe("extractOscNotifications", () => {
  test("empty string → empty array", () => {
    expect(extractOscNotifications("")).toEqual([]);
  });

  test("plain text without OSC → empty array", () => {
    expect(extractOscNotifications("hello world\r\nsome output")).toEqual([]);
  });

  test("OSC 9 single match", () => {
    const chunk = "\x1b]9;Task finished\x07";
    expect(extractOscNotifications(chunk)).toEqual([{ kind: "osc9", body: "Task finished" }]);
  });

  test("OSC 9 with ST terminator", () => {
    const chunk = "\x1b]9;Done\x1b\\";
    expect(extractOscNotifications(chunk)).toEqual([{ kind: "osc9", body: "Done" }]);
  });

  test("OSC 777 single match", () => {
    const chunk = "\x1b]777;notify;Build complete;All tests passed\x07";
    expect(extractOscNotifications(chunk)).toEqual([
      { kind: "osc777", title: "Build complete", body: "All tests passed" },
    ]);
  });

  test("OSC 99 single match — no title param", () => {
    const chunk = "\x1b]99;;Task done\x07";
    expect(extractOscNotifications(chunk)).toEqual([{ kind: "osc99", body: "Task done" }]);
  });

  test("OSC 99 with p=title param", () => {
    const chunk = "\x1b]99;p=title:My Title;Body text\x07";
    expect(extractOscNotifications(chunk)).toEqual([
      { kind: "osc99", title: "My Title", body: "Body text" },
    ]);
  });

  test("mixed OSC 9 + OSC 777 in one chunk", () => {
    const chunk = "some output\x1b]9;First\x07more text\x1b]777;notify;Title;Second\x07end";
    const results = extractOscNotifications(chunk);
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({ kind: "osc9", body: "First" });
    expect(results[1]).toEqual({ kind: "osc777", title: "Title", body: "Second" });
  });

  test("OSC 9;4 progress reports from cargo are not notifications", () => {
    const chunk =
      "\x1b]9;4;1;0\x1b\\   Compiling serde\r\n\x1b]9;4;1;37\x1b\\\x1b]9;4;1;100\x07\x1b]9;4;0;\x1b\\";
    expect(extractOscNotifications(chunk)).toEqual([]);
  });

  test("other ConEmu OSC 9 commands are not notifications", () => {
    for (const body of ["1;500", "3;title", "5", "9;/Users/me/project", "12"]) {
      expect(extractOscNotifications(`\x1b]9;${body}\x07`)).toEqual([]);
    }
  });

  test("OSC 9 text that starts with a number is still a notification", () => {
    const chunk = "\x1b]9;3 tests failed\x07\x1b]9;42;answer\x07";
    expect(extractOscNotifications(chunk)).toEqual([
      { kind: "osc9", body: "3 tests failed" },
      { kind: "osc9", body: "42;answer" },
    ]);
  });

  test("OSC 9 title field is undefined", () => {
    const chunk = "\x1b]9;body only\x07";
    const [n] = extractOscNotifications(chunk);
    expect(n.title).toBeUndefined();
  });
});

function makeFakeWindow(minimized = false) {
  return { isMinimized: () => minimized };
}

function makeNotificationCtor() {
  const showSpy = mock(() => {});
  const instances: { title: string; body: string }[] = [];
  let ctorCallCount = 0;
  let clickHandler: (() => void) | null = null;

  class FakeNotification {
    constructor(opts: { title: string; body: string }) {
      ctorCallCount += 1;
      instances.push(opts);
    }
    show = showSpy;
    on(event: string, cb: () => void) {
      if (event === "click") clickHandler = cb;
    }
  }

  const Ctor = FakeNotification as unknown as typeof import("electron").Notification;

  return {
    Ctor,
    showSpy,
    instances,
    ctorCallCount: () => ctorCallCount,
    triggerClick: () => clickHandler?.(),
  };
}

const WORKSPACE_ID = "ws-1";
const TAB_ID = "tab-1";

describe("OscNotificationDispatcher", () => {
  test("focused window on the tab — no notification, and no tab switch", () => {
    const { Ctor, ctorCallCount } = makeNotificationCtor();
    const broadcastFn = mock((_ch: string, _ev: string, _args: unknown) => {});
    const dispatcher = new OscNotificationDispatcher({
      workspaceManager: { getName: () => "WS" },
      getFocusedWindow: () => makeFakeWindow(false) as never,
      isActiveTab: (workspaceId, tabId) => workspaceId === WORKSPACE_ID && tabId === TAB_ID,
      electronNotificationCtor: Ctor,
      broadcastFn,
    });

    dispatcher.handleChunk(WORKSPACE_ID, TAB_ID, "\x1b]9;Done\x07");

    expect(ctorCallCount()).toBe(0);
    expect(broadcastFn).not.toHaveBeenCalled();
  });

  test("focused window on another tab — a notification, and no tab switch", () => {
    const { Ctor, instances } = makeNotificationCtor();
    const broadcastFn = mock((_ch: string, _ev: string, _args: unknown) => {});
    const dispatcher = new OscNotificationDispatcher({
      workspaceManager: { getName: () => "WS" },
      getFocusedWindow: () => makeFakeWindow(false) as never,
      isActiveTab: () => false,
      electronNotificationCtor: Ctor,
      broadcastFn,
    });

    dispatcher.handleChunk(WORKSPACE_ID, TAB_ID, "\x1b]9;Done\x07");

    expect(instances).toEqual([{ title: "[WS]", body: "Done" }]);
    expect(broadcastFn).not.toHaveBeenCalled();
  });

  test("minimized window counts as background — Notification ctor called", () => {
    const { Ctor, showSpy, instances, ctorCallCount } = makeNotificationCtor();
    const dispatcher = new OscNotificationDispatcher({
      workspaceManager: { getName: () => "My Workspace" },
      getFocusedWindow: () => makeFakeWindow(true) as never,
      electronNotificationCtor: Ctor,
      broadcastFn: mock(() => {}),
    });

    dispatcher.handleChunk(WORKSPACE_ID, TAB_ID, "\x1b]9;Done\x07");

    expect(ctorCallCount()).toBe(1);
    expect(showSpy).toHaveBeenCalledTimes(1);
    expect(instances[0].title).toContain("[My Workspace]");
    expect(instances[0].body).toBe("Done");
  });

  test("no focused window — Notification ctor called once", () => {
    const { Ctor, instances, ctorCallCount } = makeNotificationCtor();
    const dispatcher = new OscNotificationDispatcher({
      workspaceManager: { getName: () => "Project X" },
      getFocusedWindow: () => null,
      electronNotificationCtor: Ctor,
      broadcastFn: mock(() => {}),
    });

    dispatcher.handleChunk(WORKSPACE_ID, TAB_ID, "\x1b]777;notify;Build;Tests passed\x07");

    expect(ctorCallCount()).toBe(1);
    expect(instances[0].title).toBe("[Project X] Build");
    expect(instances[0].body).toBe("Tests passed");
  });
});
