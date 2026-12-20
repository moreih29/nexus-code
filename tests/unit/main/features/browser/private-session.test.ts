import { describe, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { clearWhenLastPageCloses } from "../../../../../src/main/features/browser/private-session";

function fakeSession() {
  return {
    clearStorageData: mock(async () => {}),
    clearCache: mock(async () => {}),
    clearAuthCache: mock(async () => {}),
  };
}

function page(session: ReturnType<typeof fakeSession>) {
  const contents = new EventEmitter() as EventEmitter & { session: unknown };
  contents.session = session;
  return contents as unknown as WebContents & EventEmitter;
}

describe("clearWhenLastPageCloses", () => {
  test("keeps the data while another private page is open", () => {
    const session = fakeSession();
    const track = clearWhenLastPageCloses();
    const first = page(session);
    const second = page(session);
    track(first);
    track(second);
    first.emit("destroyed");
    expect(session.clearStorageData).not.toHaveBeenCalled();
    second.emit("destroyed");
    expect(session.clearStorageData).toHaveBeenCalledTimes(1);
    expect(session.clearCache).toHaveBeenCalledTimes(1);
    expect(session.clearAuthCache).toHaveBeenCalledTimes(1);
  });

  test("clears again after a later private page closes", () => {
    const session = fakeSession();
    const track = clearWhenLastPageCloses();
    const first = page(session);
    track(first);
    first.emit("destroyed");
    const second = page(session);
    track(second);
    second.emit("destroyed");
    expect(session.clearStorageData).toHaveBeenCalledTimes(2);
  });
});
