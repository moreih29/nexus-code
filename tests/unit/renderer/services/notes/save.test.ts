import { expect, mock, test } from "bun:test";
import {
  createNoteAutoSave,
  registerNoteSave,
} from "../../../../../src/renderer/services/notes/save";
import { installClosePreparation } from "../../../../../src/renderer/services/window-close";
import type { TimerScheduler } from "../../../../../src/shared/util/timer-scheduler";

test.each([
  true,
  false,
])("window close flushes scheduled note edits and acknowledges their outcome (%p)", async (saved) => {
  const previousWindow = globalThis.window;
  const result = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<unknown>();
  const save = mock((_change: { title?: string }) => result.promise);
  const note = createNoteAutoSave(save, () => {});
  const unregister = registerNoteSave(note.flush);
  let prepareClose: ((args: { attempt: number }) => void) | undefined;
  const call = mock(async (_channel: string, method: string, args: unknown) => {
    if (method === "closePrepared") prepared.resolve(args);
  });
  globalThis.window = {
    ipc: {
      call,
      listen(_channel: string, _event: string, onPrepare: typeof prepareClose) {
        prepareClose = onPrepare;
        return () => {};
      },
    },
  } as unknown as typeof window;
  const unlisten = installClosePreparation();
  try {
    note.schedule({ title: "Pending title" });
    expect(save).not.toHaveBeenCalled();
    if (!prepareClose) throw new Error("missing close listener");
    prepareClose({ attempt: 1 });
    expect(save).toHaveBeenCalledWith({ title: "Pending title" });
    expect(call).not.toHaveBeenCalled();
    if (saved) result.resolve();
    else result.reject(new Error("disk write failed"));
    expect(await prepared.promise).toEqual({
      attempt: 1,
      saved,
      working: expect.any(Number),
      ...(!saved && { notesUnsaved: true }),
    });
  } finally {
    note.discard();
    unregister();
    unlisten();
    globalThis.window = previousWindow;
  }
});

test("flushing waits for in-flight note edits and the changes queued during the write", async () => {
  const first = Promise.withResolvers<void>();
  const save = mock(async (_change: { title?: string }) => {});
  save.mockImplementationOnce(() => first.promise);
  const note = createNoteAutoSave(save, () => {});
  note.schedule({ title: "Old" });
  const writing = note.flush();
  note.schedule({ title: "New" });
  const closing = note.flush();
  expect(save).toHaveBeenCalledTimes(1);
  first.resolve();
  expect(await closing).toBe(true);
  expect(await writing).toBe(true);
  expect(save.mock.calls).toEqual([[{ title: "Old" }], [{ title: "New" }]]);
});

function manualTimers() {
  let next: { run: () => void; ms: number } | undefined;
  return {
    scheduler: {
      setTimeout(run: () => void, ms: number) {
        next = { run, ms };
        return next;
      },
      clearTimeout() {
        next = undefined;
      },
    } as unknown as TimerScheduler,
    waits: () => next?.ms,
    async run() {
      const due = next;
      next = undefined;
      due?.run();
      await new Promise((done) => setTimeout(done, 0));
    },
  };
}

test("a failed save is tried again, later each time, also after its tab closed", async () => {
  const timers = manualTimers();
  let working = false;
  const saved: unknown[] = [];
  const note = createNoteAutoSave(
    async (change) => {
      if (!working) throw new Error("disk full");
      saved.push(change);
    },
    () => {},
    timers.scheduler,
  );
  const done = mock(() => {});
  note.schedule({ title: "Plan" });
  await timers.run();
  expect(timers.waits()).toBe(2000);
  await timers.run();
  expect(timers.waits()).toBe(5000);
  note.leave(done);
  await Bun.sleep(0);
  expect(timers.waits()).toBe(15_000);
  expect(done).not.toHaveBeenCalled();
  working = true;
  await timers.run();
  expect(saved).toEqual([{ title: "Plan" }]);
  expect(done).toHaveBeenCalledTimes(1);
  expect(timers.waits()).toBeUndefined();
});

test("a note that is gone is not tried again", async () => {
  const timers = manualTimers();
  const note = createNoteAutoSave(
    () => Promise.reject(Object.assign(new Error("no note"), { kind: "not-found" })),
    () => {},
    timers.scheduler,
  );
  const done = mock(() => {});
  note.schedule({ title: "Plan" });
  note.leave(done);
  await Bun.sleep(0);
  expect(done).toHaveBeenCalledTimes(1);
  expect(timers.waits()).toBeUndefined();
});
