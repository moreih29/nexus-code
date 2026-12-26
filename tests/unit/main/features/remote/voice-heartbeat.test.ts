import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import {
  PING_EVERY_MS,
  PONG_WITHIN_MS,
  VoiceHeartbeat,
} from "../../../../../src/main/features/remote/voice-heartbeat";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function watched() {
  let pong = () => {};
  let at = 0;
  const ping = mock(() => {});
  const dead = mock(() => {});
  const heartbeat = new VoiceHeartbeat(
    {
      ping,
      on(_event, listener) {
        pong = listener;
      },
    },
    dead,
    () => at,
  );
  const pass = (ms: number) => {
    for (const end = at + ms; at < end; ) {
      at += PING_EVERY_MS;
      jest.advanceTimersByTime(PING_EVERY_MS);
    }
  };
  return { ping, dead, heartbeat, pass, pong: () => pong() };
}

test("a connection that stops answering is given up, with how long its audio may be lost", () => {
  const { dead, heartbeat, pass, pong } = watched();
  pong();
  pass(PING_EVERY_MS);
  pong();
  pass(PING_EVERY_MS + PONG_WITHIN_MS + PING_EVERY_MS);
  expect(dead).toHaveBeenCalledTimes(1);
  expect(heartbeat.lostMs).toBeGreaterThanOrEqual(PONG_WITHIN_MS);
  expect(heartbeat.lostMs).toBeLessThanOrEqual(20_000);
});

test("a connection that answers goes on", () => {
  const { ping, dead, pass, pong } = watched();
  for (let i = 0; i < 20; i++) {
    pong();
    pass(PING_EVERY_MS);
  }
  expect(ping.mock.calls.length).toBeGreaterThan(15);
  expect(dead).not.toHaveBeenCalled();
});

test("a server that never answers pings is left alone", () => {
  const { dead, pass } = watched();
  pass(120_000);
  expect(dead).not.toHaveBeenCalled();
});
