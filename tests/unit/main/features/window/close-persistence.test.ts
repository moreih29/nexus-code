import { expect, mock, test } from "bun:test";
import {
  type AskToClose,
  ClosePersistence,
} from "../../../../../src/main/features/window/close-persistence";
import type { TimerScheduler } from "../../../../../src/shared/util/timer-scheduler";

function fakeTimer(): TimerScheduler & { expire(): void } {
  const timers = new Set<() => void>();
  return {
    setTimeout(callback) {
      timers.add(callback);
      return callback;
    },
    clearTimeout(handle) {
      timers.delete(handle as () => void);
    },
    expire() {
      const pending = [...timers];
      timers.clear();
      for (const callback of pending) callback();
    },
  };
}

const agree = async () => true;
const stays = { working: () => 0, outliveWindow: () => false };

function fakeWindow(id: number, onClose: () => void = () => {}) {
  const attempts: number[] = [];
  const requests: unknown[] = [];
  return {
    attempts,
    requests,
    webContents: {
      id,
      reload: mock(() => {}),
      send(_wire: string, _channel: string, _event: string, args: unknown) {
        attempts.push((args as { attempt: number }).attempt);
        requests.push(args);
      },
    },
    isDestroyed: () => false,
    close: mock(onClose),
  };
}

test("quit waits per window, bounds an absent reply, and flushes anew after unload is cancelled", async () => {
  const timer = fakeTimer();
  const warn = mock((_message: string) => {});
  let now = 100;
  const persistence = new ClosePersistence(warn, agree, stays, timer, () => now);
  const first = fakeWindow(1);
  const second = fakeWindow(2);
  const windows = [first, second];
  const event = { preventDefault: mock(() => {}) };
  const replayed = Promise.withResolvers<void>();
  const replay = mock(() => {
    const nativeQuit = { preventDefault: mock(() => {}) };
    persistence.interceptQuit(nativeQuit, windows, replay);
    expect(nativeQuit.preventDefault).not.toHaveBeenCalled();
    persistence.interceptClose(nativeQuit, first);
    expect(nativeQuit.preventDefault).not.toHaveBeenCalled();
    replayed.resolve();
  });

  persistence.interceptQuit(event, windows, replay);
  expect(event.preventDefault).toHaveBeenCalledTimes(1);
  persistence.acknowledge(1, first.attempts[0], { saved: true });
  persistence.acknowledge(1, second.attempts[0], { saved: true });
  expect(replay).not.toHaveBeenCalled();
  now += 1_000;
  timer.expire();
  await replayed.promise;
  expect(persistence.remainingQuitMs()).toBe(2_000);
  expect(warn).toHaveBeenCalledTimes(1);

  persistence.cancelQuit();
  now += 50;
  const retry = Promise.withResolvers<void>();
  persistence.interceptQuit(event, windows, retry.resolve);
  expect(first.attempts).toHaveLength(2);
  expect(second.attempts).toHaveLength(2);
  persistence.acknowledge(1, first.attempts[1], { saved: true });
  persistence.acknowledge(2, second.attempts[1], { saved: true });
  await retry.promise;
  expect(persistence.remainingQuitMs()).toBe(3_000);
  expect(warn).toHaveBeenCalledTimes(1);
});

test("a failed layout write still resumes one window close through its native guard", async () => {
  const warn = mock((_message: string) => {});
  const persistence = new ClosePersistence(warn, agree, stays, fakeTimer());
  const replayed = Promise.withResolvers<void>();
  const replay = { preventDefault: mock(() => {}) };
  const win = fakeWindow(1, () => {
    persistence.interceptClose(replay, win);
    replayed.resolve();
  });
  const event = { preventDefault: mock(() => {}) };

  persistence.interceptClose(event, win);
  persistence.interceptClose(event, win);
  expect(win.attempts).toHaveLength(1);
  persistence.acknowledge(1, win.attempts[0], { saved: false });
  await replayed.promise;
  expect(win.close).toHaveBeenCalledTimes(1);
  expect(replay.preventDefault).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(1);
});

test.each([
  [new Error("Object has been destroyed"), "Error: Object has been destroyed"],
  [
    new TypeError("An object could not be cloned."),
    "Error: TypeError: An object could not be cloned.",
  ],
])("a window that cannot be asked to save is logged with one error name", async (thrown, text) => {
  const warn = mock((_message: string) => {});
  const persistence = new ClosePersistence(warn, agree, stays, fakeTimer());
  const win = {
    ...fakeWindow(4),
    webContents: {
      id: 4,
      reload() {},
      send() {
        throw thrown;
      },
    },
  };

  await persistence.prepareUpdaterClose([win]);
  expect(warn.mock.calls).toEqual([[`Save did not complete for window 4: ${text}`]]);
});

test("update preparation requests a bounded flush from each window before native closure", async () => {
  const timer = fakeTimer();
  const persistence = new ClosePersistence(() => {}, agree, stays, timer);
  const first = fakeWindow(1);
  const second = fakeWindow(2);
  const prepared = mock(() => {});
  const preparing = persistence.prepareUpdaterClose([first, second]).then(prepared);

  expect(first.attempts).toHaveLength(1);
  expect(second.attempts).toHaveLength(1);
  persistence.acknowledge(1, first.attempts[0], { saved: true });
  expect(prepared).not.toHaveBeenCalled();
  timer.expire();
  await preparing;

  expect(first.close).not.toHaveBeenCalled();
  expect(second.close).not.toHaveBeenCalled();
  persistence.allowUpdaterClose();
  const event = { preventDefault: mock(() => {}) };
  persistence.interceptClose(event, first);
  expect(event.preventDefault).not.toHaveBeenCalled();
});

const settled = () => new Promise((done) => setTimeout(done, 0));

test("quitting asks about what would be lost, and stays open when the user cancels", async () => {
  const ask = mock<AskToClose>(async () => false);
  const persistence = new ClosePersistence(() => {}, ask, stays, fakeTimer());
  const win = fakeWindow(1);
  const quit = mock(() => {});
  const event = { preventDefault: mock(() => {}) };

  persistence.interceptQuit(event, [win], quit);
  persistence.acknowledge(1, win.attempts[0], { saved: true, recording: "on", working: 2 });
  await settled();
  expect(ask.mock.calls).toEqual([["quit", { notesUnsaved: false, recording: true, working: 2 }]]);
  expect(quit).not.toHaveBeenCalled();
  expect(win.attempts).toHaveLength(1);

  ask.mockResolvedValue(true);
  persistence.interceptQuit(event, [win], quit);
  persistence.acknowledge(1, win.attempts[1], { saved: true, recording: "on" });
  await settled();
  expect(win.requests[2]).toEqual({ attempt: win.attempts[2], endRecording: true });
  expect(quit).not.toHaveBeenCalled();
  persistence.acknowledge(1, win.attempts[2], { saved: true });
  await settled();
  expect(quit).toHaveBeenCalledTimes(1);
});

test("a quit nobody is there to answer ends the recording without asking", async () => {
  const ask = mock<AskToClose>(async () => false);
  const persistence = new ClosePersistence(() => {}, ask, stays, fakeTimer());
  const win = fakeWindow(1);
  const quit = mock(() => {});
  persistence.askNothing();
  persistence.interceptQuit({ preventDefault() {} }, [win], quit);
  persistence.acknowledge(1, win.attempts[0], {
    saved: false,
    notesUnsaved: true,
    recording: "on",
  });
  await settled();
  persistence.acknowledge(1, win.attempts[1], { saved: true });
  await settled();
  expect(ask).not.toHaveBeenCalled();
  expect(quit).toHaveBeenCalledTimes(1);
});

test("loading the window again saves first, and asks about a recording but not about chats", async () => {
  const ask = mock<AskToClose>(async () => false);
  const persistence = new ClosePersistence(() => {}, ask, stays, fakeTimer());
  const win = fakeWindow(1);
  persistence.reload(win);
  expect(win.webContents.reload).not.toHaveBeenCalled();
  persistence.acknowledge(1, win.attempts[0], { saved: true, working: 1 });
  await settled();
  expect(ask).not.toHaveBeenCalled();
  expect(win.webContents.reload).toHaveBeenCalledTimes(1);

  persistence.reload(win);
  persistence.acknowledge(1, win.attempts[1], { saved: true, recording: "on" });
  await settled();
  expect(ask).toHaveBeenCalledTimes(1);
  expect(win.webContents.reload).toHaveBeenCalledTimes(1);
});

test("a window whose chats go on without it closes without asking about them", async () => {
  const ask = mock<AskToClose>(async () => false);
  const persistence = new ClosePersistence(
    () => {},
    ask,
    { working: () => 1, outliveWindow: () => true },
    fakeTimer(),
  );
  const win = fakeWindow(1);
  persistence.interceptClose({ preventDefault() {} }, win);
  persistence.acknowledge(1, win.attempts[0], { saved: true, working: 1 });
  await settled();
  expect(ask).not.toHaveBeenCalled();
  expect(win.close).toHaveBeenCalledTimes(1);
});

test("quitting without a window asks about the chats still working, and only then", async () => {
  let answer = false;
  const ask = mock<AskToClose>(async () => answer);
  const persistence = new ClosePersistence(
    () => {},
    ask,
    { working: () => 2, outliveWindow: () => true },
    fakeTimer(),
  );
  const quit = mock(() => {});
  const event = { preventDefault: mock(() => {}) };
  persistence.interceptQuit(event, [], quit);
  await settled();
  expect(event.preventDefault).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls).toEqual([["quit", { notesUnsaved: false, recording: false, working: 2 }]]);
  expect(quit).not.toHaveBeenCalled();

  answer = true;
  persistence.interceptQuit(event, [], quit);
  await settled();
  expect(quit).toHaveBeenCalledTimes(1);

  const idle = { preventDefault: mock(() => {}) };
  new ClosePersistence(() => {}, ask, {
    working: () => 0,
    outliveWindow: () => true,
  }).interceptQuit(idle, [], quit);
  expect(idle.preventDefault).not.toHaveBeenCalled();
});
