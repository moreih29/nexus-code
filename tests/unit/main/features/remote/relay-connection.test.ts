import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import {
  OutdatedError,
  ServerError,
  SignedOutError,
  UnreachableError,
} from "../../../../../src/main/features/remote/errors";
import { RelayConnection } from "../../../../../src/main/features/remote/relay-connection";
import {
  CLOSE_FLOODING,
  CLOSE_REPLACED,
  CLOSE_SIGNED_OUT,
  RELAY_PING,
  RELAY_PONG,
  REPLACED_RETRY_MS,
  type RelayStatus,
  SEND_BUFFER_STALL_MS,
  SIGNED_OUT_RETRY_MS,
  SOCKET_OPEN_TIMEOUT_MS,
  WAKE_PONG_WAIT_MS,
} from "../../../../../src/main/features/remote/relay-support";
import { SocketRetryAfter } from "../../../../../src/main/features/remote/retry-after";
import {
  RETURN_CHECK_MS,
  returnToProxy,
  ServerRoute,
} from "../../../../../src/main/features/remote/route";
import { mainInfoMock, mainWarnMock } from "../../../../log-test-spies";

class FakeSocket {
  readyState = 0;
  bufferedAmount = 0;
  private readonly listeners = new Map<string, ((event: never) => void)[]>();
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (event: never) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  on(type: "unexpected-response", listener: (request: unknown, response: never) => void) {
    this.addEventListener(type, (response) => listener({}, response));
  }
  emit(type: string, event: object = {}) {
    if (type === "open") this.readyState = 1;
    if (type === "close") this.readyState = 3;
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
  readonly sent: string[] = [];
  readonly closes: [number | undefined, string | undefined][] = [];
  closed = false;
  send(text: string) {
    this.sent.push(text);
  }
  close(code?: number, reason?: string) {
    this.closes.push([code, reason]);
    this.closed = true;
    this.readyState = 2;
  }
}

describe("relay connection rate limits", () => {
  afterEach(() => jest.useRealTimers());

  test.each([
    [60, 60_000],
    [600, 300_000],
    [undefined, 1_000],
  ] as const)("a ticket 429 uses Retry-After %p and waits %i ms", async (seconds, delay) => {
    jest.useFakeTimers();
    const url = jest.fn(async () => "wss://nexus.example/relay?ticket=fresh");
    url.mockRejectedValueOnce(new ServerError(429, undefined, "POST /relay/ticket", seconds));
    const relay = new RelayConnection({
      url,
      onOpen: () => {},
      onFrame: () => {},
      onStatus: () => {},
      onSignedOut: () => {},
      socket: (address) => new FakeSocket(address),
      backoff: () => 1_000,
      retryAfter: new SocketRetryAfter(Date.now),
    });
    try {
      relay.start();
      await Promise.resolve();
      jest.advanceTimersByTime(delay - 1);
      expect(url).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      expect(url).toHaveBeenCalledTimes(2);
      await Promise.resolve();
    } finally {
      relay.stop();
    }
  });

  test.each([
    ["date", 60_000],
    ["missing", 1_000],
  ] as const)("an upgrade 429 with %s Retry-After waits %i ms", async (header, delay) => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const cooldown = new SocketRetryAfter(Date.now);
    const url = jest.fn(async () => "wss://nexus.example/relay?ticket=fresh");
    const socket = new FakeSocket("wss://nexus.example/relay?ticket=fresh");
    const unreachable = jest.fn();
    const relay = new RelayConnection({
      url,
      onOpen: () => {},
      onFrame: () => {},
      onStatus: () => {},
      onSignedOut: () => {},
      unreachable,
      socket: () => socket,
      backoff: () => 1_000,
      retryAfter: cooldown,
    });
    try {
      relay.start();
      await Promise.resolve();
      const destroy = jest.fn();
      socket.emit("unexpected-response", {
        statusCode: 429,
        headers:
          header === "date" ? { "retry-after": new Date(Date.now() + delay).toUTCString() } : {},
        destroy,
      });
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(socket.closed).toBe(true);
      expect(unreachable).not.toHaveBeenCalled();
      jest.advanceTimersByTime(delay - 100);
      if (header === "date") {
        relay.reconnect();
        relay.stop();
        relay.start();
      }
      jest.advanceTimersByTime(99);
      expect(url).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      expect(url).toHaveBeenCalledTimes(2);
      await Promise.resolve();
    } finally {
      relay.stop();
    }
  });
});

test("ws exposes a 429 upgrade refusal and handles text, binary, and close after retry", async () => {
  let now = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      if (now === 60_000 && server.upgrade(request)) return;
      return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
    },
    websocket: {
      open(socket) {
        socket.send(Buffer.from('{"t":"presence","self":"binary","devices":[]}'));
        socket.send('{"t":"presence","self":"a","devices":[]}');
        socket.close(CLOSE_SIGNED_OUT, "signed-out");
      },
      message() {},
    },
  });
  const waiting = Promise.withResolvers<void>();
  const received = Promise.withResolvers<unknown>();
  const signedOut = Promise.withResolvers<void>();
  const onFrame = jest.fn(received.resolve);
  const cooldown = new SocketRetryAfter(() => now);
  const unreachable = jest.fn();
  const relay = new RelayConnection({
    url: async () => `ws://127.0.0.1:${server.port}/relay?ticket=mock`,
    onOpen: () => {},
    onFrame,
    onStatus: (status) => {
      if (status === "waiting") waiting.resolve();
    },
    onSignedOut: signedOut.resolve,
    unreachable,
    retryAfter: cooldown,
  });
  try {
    relay.start();
    await waiting.promise;
    expect(cooldown.remaining()).toBe(60_000);
    expect(unreachable).not.toHaveBeenCalled();
    now = 60_000;
    relay.reconnect();
    expect(await received.promise).toMatchObject({ t: "presence", self: "a", devices: [] });
    await signedOut.promise;
    expect(onFrame).toHaveBeenCalledTimes(1);
  } finally {
    relay.stop();
    await server.stop(true);
  }
});

test("a non-429 upgrade refusal follows the relay's usual close path once", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null, { status: 503 }),
  });
  const address = `ws://127.0.0.1:${server.port}/relay?ticket=mock`;
  const waiting = Promise.withResolvers<void>();
  const unreachable = jest.fn();
  const backoff = jest.fn(() => 60_000);
  const relay = new RelayConnection({
    url: async () => address,
    onOpen: () => {},
    onFrame: () => {},
    onStatus: (status) => {
      if (status === "waiting") waiting.resolve();
    },
    onSignedOut: () => {},
    unreachable,
    backoff,
  });
  try {
    relay.start();
    await waiting.promise;
    expect(unreachable).toHaveBeenCalledTimes(1);
    expect(unreachable).toHaveBeenCalledWith(address);
    expect(backoff).toHaveBeenCalledTimes(1);
  } finally {
    relay.stop();
    await server.stop(true);
  }
});

test("a socket closed before it opened is told as unreachable; one closed after is not", async () => {
  const sockets: FakeSocket[] = [];
  const unreachable: string[] = [];
  let n = 0;
  const relay = new RelayConnection({
    url: async () => `wss://proxy.example/relay?ticket=t${++n}`,
    onOpen: () => {},
    onFrame: () => {},
    onStatus: () => {},
    onSignedOut: () => {},
    unreachable: (url) => unreachable.push(url),
    socket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket as never;
    },
    backoff: () => 0,
  });
  const next = async (count: number) => {
    for (let i = 0; i < 50 && sockets.length < count; i++) await Bun.sleep(1);
    const socket = sockets[count - 1];
    if (!socket) throw new Error("no socket");
    return socket;
  };
  relay.start();
  (await next(1)).emit("close", { code: 1006 });
  expect(unreachable).toEqual(["wss://proxy.example/relay?ticket=t1"]);
  const second = await next(2);
  second.emit("open");
  second.emit("close", { code: 1006 });
  expect(unreachable).toHaveLength(1);
  await next(3);
  relay.stop();
});

test("reconnect opens a new socket now; the old one's close is not taken for a loss", async () => {
  const sockets: FakeSocket[] = [];
  const unreachable: string[] = [];
  const relay = new RelayConnection({
    url: async () => "wss://nexus.example/relay?ticket=t",
    onOpen: () => {},
    onFrame: () => {},
    onStatus: () => {},
    onSignedOut: () => {},
    unreachable: (url) => unreachable.push(url),
    socket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket as never;
    },
    backoff: () => 60_000,
  });
  const settle = async (count: number) => {
    for (let i = 0; i < 50 && sockets.length < count; i++) await Bun.sleep(1);
  };
  relay.start();
  await settle(1);
  sockets[0]?.emit("open");
  relay.reconnect();
  await settle(2);
  expect(sockets).toHaveLength(2);
  sockets[0]?.emit("close", { code: 1000 });
  await Bun.sleep(5);
  expect([sockets.length, unreachable]).toEqual([2, []]);
  relay.stop();
  relay.reconnect();
  await Bun.sleep(5);
  expect(sockets).toHaveLength(2);
});

test("a ticket that says the app is too old gives up: no socket, no retry, not signed out", async () => {
  const statuses: RelayStatus[] = [];
  let asked = 0;
  let signedOut = false;
  const relay = new RelayConnection({
    url: async () => {
      asked += 1;
      throw new OutdatedError();
    },
    onOpen: () => {},
    onFrame: () => {},
    onStatus: (status) => statuses.push(status),
    onSignedOut: () => {
      signedOut = true;
    },
    socket: () => {
      throw new Error("no socket should open");
    },
    backoff: () => 0,
  });
  relay.start();
  for (let i = 0; i < 20; i++) await Bun.sleep(1);
  expect(statuses).toEqual(["connecting", "outdated"]);
  expect(asked).toBe(1);
  expect(signedOut).toBe(false);
  relay.reconnect();
  for (let i = 0; i < 5; i++) await Bun.sleep(1);
  expect(asked).toBe(1);
});

test("any other failure to get a ticket waits and tries again", async () => {
  const statuses: RelayStatus[] = [];
  let asked = 0;
  const relay = new RelayConnection({
    url: async () => {
      asked += 1;
      throw new UnreachableError(new TypeError("fetch failed"));
    },
    onOpen: () => {},
    onFrame: () => {},
    onStatus: (status) => statuses.push(status),
    onSignedOut: () => {},
    backoff: () => 0,
  });
  relay.start();
  for (let i = 0; i < 50 && asked < 3; i++) await Bun.sleep(1);
  relay.stop();
  expect(asked).toBeGreaterThanOrEqual(3);
  expect(statuses.slice(0, 3)).toEqual(["connecting", "waiting", "connecting"]);
});

test("lost from the room, it comes back at once; lost again within 30 s, it waits", async () => {
  const sockets: FakeSocket[] = [];
  const statuses: RelayStatus[] = [];
  let now = 1_000_000;
  const relay = new RelayConnection({
    url: async () => "wss://nexus.example/relay?ticket=t",
    onOpen: () => {},
    onFrame: () => {},
    onStatus: (status) => statuses.push(status),
    onSignedOut: () => {},
    socket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket as never;
    },
    backoff: () => 60_000,
    now: () => now,
  });
  const next = async (count: number) => {
    for (let i = 0; i < 50 && sockets.length < count; i++) await Bun.sleep(1);
    return sockets[count - 1];
  };
  relay.start();
  const first = await next(1);
  first?.emit("open");
  first?.emit("close", { code: 1012 });
  const second = await next(2);
  expect(second).toBeDefined();
  expect(statuses).not.toContain("waiting");
  now += 10_000;
  second?.emit("open");
  second?.emit("close", { code: 1006 });
  await Bun.sleep(5);
  expect(sockets).toHaveLength(2);
  expect(statuses.at(-1)).toBe("waiting");
  relay.stop();
});

test("a socket that never opened does not try again at once", async () => {
  const sockets: FakeSocket[] = [];
  const relay = new RelayConnection({
    url: async () => "wss://nexus.example/relay?ticket=t",
    onOpen: () => {},
    onFrame: () => {},
    onStatus: () => {},
    onSignedOut: () => {},
    socket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket as never;
    },
    backoff: () => 60_000,
  });
  relay.start();
  for (let i = 0; i < 50 && sockets.length < 1; i++) await Bun.sleep(1);
  sockets[0]?.emit("close", { code: 1006 });
  await Bun.sleep(5);
  expect(sockets).toHaveLength(1);
  relay.stop();
});

describe("relay ticket ownership", () => {
  const firstUrl = "wss://nexus.example/relay?ticket=old";
  const nextUrl = "wss://proxy.example/relay?ticket=new";

  function harness() {
    const first = Promise.withResolvers<string>();
    const next = Promise.withResolvers<string>();
    const tickets = [first, next];
    const sockets: FakeSocket[] = [];
    const statuses: RelayStatus[] = [];
    const signedOut = jest.fn();
    const url = jest.fn(() => {
      const ticket = tickets.shift();
      if (!ticket) throw new Error("unexpected ticket request");
      return ticket.promise;
    });
    const relay = new RelayConnection({
      url,
      onOpen: () => {},
      onFrame: () => {},
      onStatus: (status) => statuses.push(status),
      onSignedOut: signedOut,
      socket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
      backoff: () => 100,
    });
    relay.start();
    return { relay, first, next, url, sockets, statuses, signedOut };
  }

  afterEach(() => jest.useRealTimers());

  test.each([
    "first",
    "last",
  ] as const)("only opens the current socket when the stale ticket succeeds %s", async (order) => {
    jest.useFakeTimers();
    const { relay, first, next, sockets } = harness();
    try {
      relay.reconnect();
      if (order === "first") {
        first.resolve(firstUrl);
        await Promise.resolve();
        expect(sockets).toHaveLength(0);
      }
      next.resolve(nextUrl);
      await Promise.resolve();
      sockets[0]?.emit("open");
      if (order === "last") {
        first.resolve(firstUrl);
        await Promise.resolve();
      }
      expect(sockets.map((socket) => socket.url)).toEqual([nextUrl]);
    } finally {
      relay.stop();
    }
    expect(sockets.every((socket) => socket.closed)).toBe(true);
  });

  test.each([
    ["retry", () => new UnreachableError(new TypeError("unreachable"))],
    ["give up", () => new OutdatedError()],
    ["sign out", () => new SignedOutError()],
  ] as const)("a stale ticket cannot %s after the replacement is online", async (_action, error) => {
    jest.useFakeTimers();
    const { relay, first, next, url, sockets, statuses, signedOut } = harness();
    try {
      relay.reconnect();
      next.resolve(nextUrl);
      await Promise.resolve();
      sockets[0]?.emit("open");

      first.reject(error());
      await Promise.resolve();
      jest.advanceTimersByTime(100);

      expect(statuses).toEqual(["connecting", "online"]);
      expect(sockets.map((socket) => [socket.url, socket.closed])).toEqual([[nextUrl, false]]);
      expect(url).toHaveBeenCalledTimes(2);
      expect(signedOut).not.toHaveBeenCalled();
    } finally {
      relay.stop();
    }
  });

  function settling() {
    jest.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const statuses: string[] = [];
    const signedOut = mock(() => {});
    const relay = new RelayConnection({
      url: async () => firstUrl,
      onOpen() {},
      onFrame() {},
      onStatus: (status) => void statuses.push(status),
      onSignedOut: signedOut,
      socket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket as never;
      },
      backoff: () => 1_000,
    });
    const pass = async (ms: number) => {
      jest.advanceTimersByTime(ms);
      await Promise.resolve();
      await Promise.resolve();
    };
    const end = async (code: number) => {
      sockets.at(-1)?.emit("open");
      sockets.at(-1)?.emit("close", { code });
      await Promise.resolve();
    };
    return { relay, sockets, statuses, signedOut, pass, end };
  }

  test("a replaced connection comes back three times, then waits for a wake or the user", async () => {
    const { relay, sockets, statuses, pass, end } = settling();
    try {
      relay.start();
      await pass(0);
      for (const [n, delay] of REPLACED_RETRY_MS.entries()) {
        await end(CLOSE_REPLACED);
        expect(statuses.at(-1)).toBe("waiting");
        await pass(delay - 1);
        expect(sockets).toHaveLength(n + 1);
        await pass(1);
        expect(sockets).toHaveLength(n + 2);
      }
      await end(CLOSE_REPLACED);
      expect(statuses.at(-1)).toBe("replaced");
      relay.reconnect();
      await pass(24 * 60 * 60_000);
      expect(sockets).toHaveLength(4);

      relay.wake();
      await pass(0);
      expect(sockets).toHaveLength(5);
      for (const delay of REPLACED_RETRY_MS) {
        await end(CLOSE_REPLACED);
        await pass(delay);
      }
      await end(CLOSE_REPLACED);
      expect(statuses.at(-1)).toBe("replaced");
      relay.resume();
      await pass(0);
      sockets.at(-1)?.emit("open");
      expect(statuses.at(-1)).toBe("online");
    } finally {
      relay.stop();
    }
  });

  test("a device told it is signed out asks, and comes back if it is not", async () => {
    const { relay, sockets, statuses, signedOut, pass, end } = settling();
    try {
      relay.start();
      await pass(0);
      await end(CLOSE_SIGNED_OUT);
      expect(signedOut).toHaveBeenCalledTimes(1);
      expect(statuses.at(-1)).toBe("waiting");
      await pass(SIGNED_OUT_RETRY_MS);
      expect(sockets).toHaveLength(2);
      await end(CLOSE_SIGNED_OUT);
      await pass(SIGNED_OUT_RETRY_MS);
      expect(sockets).toHaveLength(2);
      await pass(SIGNED_OUT_RETRY_MS);
      expect(sockets).toHaveLength(3);
    } finally {
      relay.stop();
    }
  });

  test("waking connects at once instead of waiting out a retry, but not a flood's wait", async () => {
    const { relay, sockets, pass, end } = settling();
    try {
      relay.start();
      await pass(0);
      sockets[0]?.emit("close", { code: 1006 });
      relay.wake();
      await pass(0);
      expect(sockets).toHaveLength(2);
      await end(CLOSE_FLOODING);
      relay.wake();
      await pass(0);
      expect(sockets).toHaveLength(2);
    } finally {
      relay.stop();
    }
  });

  test("a retry queued before an explicit reconnect cannot open another socket", async () => {
    jest.useFakeTimers();
    const { relay, first, next, sockets, statuses, url } = harness();
    try {
      first.resolve(firstUrl);
      await Promise.resolve();
      sockets[0]?.emit("close", { code: 1006 });
      expect(statuses.at(-1)).toBe("waiting");
      relay.reconnect();
      next.resolve(nextUrl);
      await Promise.resolve();
      sockets[1]?.emit("open");

      jest.advanceTimersByTime(1_000);
      await Promise.resolve();
      expect(url).toHaveBeenCalledTimes(2);
      expect(sockets).toHaveLength(2);
      expect(statuses.at(-1)).toBe("online");
    } finally {
      relay.stop();
    }
  });

  test("a ticket from before stop cannot open a socket after start", async () => {
    jest.useFakeTimers();
    const { relay, first, next, sockets } = harness();
    try {
      relay.stop();
      relay.start();
      first.resolve(firstUrl);
      await Promise.resolve();
      expect(sockets).toHaveLength(0);
      next.resolve(nextUrl);
      await Promise.resolve();
      expect(sockets.map((socket) => socket.url)).toEqual([nextUrl]);
    } finally {
      relay.stop();
    }
  });

  test("a stop during the connecting notification prevents asking for a ticket", () => {
    const url = jest.fn(async () => firstUrl);
    const relay = new RelayConnection({
      url,
      onOpen: () => {},
      onFrame: () => {},
      onStatus: (status) => {
        if (status === "connecting") relay.stop();
      },
      onSignedOut: () => {},
    });
    relay.start();
    expect(url).not.toHaveBeenCalled();
  });
});

test("a proxy probe completing during automatic reconnect leaves the pending ticket in charge", async () => {
  const ticket = Promise.withResolvers<string>();
  const response = Promise.withResolvers<Response>();
  const sockets: FakeSocket[] = [];
  const url = jest.fn(() =>
    sockets.length === 0
      ? Promise.resolve("wss://nexus.example/relay?ticket=direct")
      : ticket.promise,
  );
  const relay = new RelayConnection({
    url,
    onOpen: () => {},
    onFrame: () => {},
    onStatus: () => {},
    onSignedOut: () => {},
    socket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
  });
  const probe = returnToProxy({
    route: new ServerRoute("https://nexus.example", "https://proxy.example", () => 0),
    via: () => relay.onlineRoute(),
    now: () => performance.now() + RETURN_CHECK_MS,
    reconnect: () => relay.reconnect(),
    fetch: (() => response.promise) as typeof fetch,
  });
  try {
    relay.start();
    await Promise.resolve();
    sockets[0]?.emit("open");
    const pending = probe.check();
    sockets[0]?.emit("close", { code: 1006 });
    expect(url).toHaveBeenCalledTimes(2);

    response.resolve(new Response("{}"));
    await pending;
    expect(url).toHaveBeenCalledTimes(2);
    ticket.resolve("wss://proxy.example/relay?ticket=recovered");
    await Promise.resolve();
    sockets[1]?.emit("open");
    expect(relay.onlineRoute()?.origin).toBe("wss://proxy.example");
    expect(sockets).toHaveLength(2);
  } finally {
    probe.stop();
    relay.stop();
  }
  expect(sockets[1]?.closed).toBe(true);
});

describe("the heartbeat", () => {
  const heartbeat = { every: 25, wait: 15 };
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function open(timing = heartbeat) {
    const sockets: FakeSocket[] = [];
    const frames: unknown[] = [];
    const statuses: RelayStatus[] = [];
    const relay = new RelayConnection({
      url: async () => "wss://nexus.example/relay?ticket=t",
      onOpen: () => {},
      onFrame: (frame) => frames.push(frame),
      onStatus: (status) => statuses.push(status),
      onSignedOut: () => {},
      socket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
      backoff: () => 60_000,
      heartbeat: timing,
    });
    relay.start();
    await Promise.resolve();
    const socket = sockets[0];
    if (!socket) throw new Error("no socket");
    socket.emit("open");
    return { relay, sockets, frames, statuses, socket };
  }

  test("waking replaces an outstanding heartbeat and an immediate pong cancels the retry", async () => {
    const { relay, socket } = await open({ every: 10_000, wait: 6_000 });
    try {
      jest.advanceTimersByTime(10_000);
      relay.wake();
      expect(socket.sent).toEqual([RELAY_PING, RELAY_PING]);
      socket.emit("message", { data: RELAY_PONG });
      jest.advanceTimersByTime(2 * WAKE_PONG_WAIT_MS);
      expect(socket.sent).toHaveLength(2);
      expect(socket.closed).toBe(false);
    } finally {
      relay.stop();
    }
  });

  test.each([true, false])("wake tries again after 2.5 seconds (pong: %s)", async (answered) => {
    const { relay, socket } = await open({ every: 25_000, wait: 10_000 });
    try {
      relay.wake();
      expect(socket.sent).toEqual([RELAY_PING]);
      jest.advanceTimersByTime(WAKE_PONG_WAIT_MS - 1);
      expect(socket.sent).toHaveLength(1);
      jest.advanceTimersByTime(1);
      expect(socket.sent).toEqual([RELAY_PING, RELAY_PING]);
      expect(socket.closed).toBe(false);
      if (answered) socket.emit("message", { data: RELAY_PONG });
      jest.advanceTimersByTime(WAKE_PONG_WAIT_MS);
      expect(socket.closes).toEqual(answered ? [] : [[1000, "pong-timeout"]]);
    } finally {
      relay.stop();
    }
  });

  test("an answered heartbeat keeps the socket, and the answer is no frame", async () => {
    const { relay, sockets, frames, socket } = await open();
    try {
      for (let beat = 0; beat < 3; beat++) {
        jest.advanceTimersByTime(heartbeat.every);
        expect(socket.sent[beat]).toBe(RELAY_PING);
        socket.emit("message", { data: RELAY_PONG });
      }
      expect([sockets.length, socket.closed, frames]).toEqual([1, false, []]);
    } finally {
      relay.stop();
    }
  });

  test("two consecutive misses reopen the socket with a diagnostic close reason", async () => {
    const { relay, sockets, statuses, socket } = await open();
    try {
      const logsBefore = mainInfoMock.mock.calls.length;
      jest.advanceTimersByTime(heartbeat.every);
      expect(socket.sent).toEqual([RELAY_PING]);
      jest.advanceTimersByTime(heartbeat.wait - 1);
      expect(socket.closed).toBe(false);

      jest.advanceTimersByTime(1);
      expect(socket.closed).toBe(false);
      jest.advanceTimersByTime(heartbeat.every);
      await Promise.resolve();
      expect(socket.closed).toBe(true);
      expect(socket.closes).toEqual([[1000, "pong-timeout"]]);
      const logs = mainInfoMock.mock.calls.slice(logsBefore).map(([message]) => message);
      expect(logs).toContain("Relay closing socket code=1000 reason=pong-timeout");
      expect(logs).toContain("Relay connecting reason=pong-timeout");
      expect(sockets).toHaveLength(2);
      expect(statuses).not.toContain("waiting");

      socket.emit("close", { code: 1006 });
      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
      expect(sockets).toHaveLength(2);
    } finally {
      relay.stop();
    }
  });

  test("a pong received between misses clears the miss count", async () => {
    const { relay, socket } = await open();
    try {
      jest.advanceTimersByTime(heartbeat.every + heartbeat.wait);
      jest.advanceTimersByTime(heartbeat.every - heartbeat.wait);
      socket.emit("message", { data: RELAY_PONG });
      jest.advanceTimersByTime(heartbeat.every + heartbeat.wait);
      expect(socket.closed).toBe(false);
      jest.advanceTimersByTime(heartbeat.every);
      expect(socket.closes).toEqual([[1000, "pong-timeout"]]);
    } finally {
      relay.stop();
    }
  });

  test("a late pong timer leaves the socket open and gives a queued pong time to arrive", async () => {
    const { relay, socket } = await open();
    const now = performance.now.bind(performance);
    let slipMs = 0;
    const clock = jest.spyOn(performance, "now").mockImplementation(() => now() + slipMs);
    try {
      const warnings = mainWarnMock.mock.calls.length;
      jest.advanceTimersByTime(heartbeat.every);
      slipMs = 2_000;
      jest.advanceTimersByTime(heartbeat.wait);
      expect(mainWarnMock.mock.calls.slice(warnings)).toEqual([]);
      socket.emit("message", { data: RELAY_PONG });
      jest.advanceTimersByTime(heartbeat.every);
      expect(socket.closed).toBe(false);
      expect(mainWarnMock.mock.calls.slice(warnings).map(([message]) => message)).toEqual([
        expect.stringContaining("consecutive=1 reconnect=false"),
      ]);
    } finally {
      clock.mockRestore();
      relay.stop();
    }
  });

  test("relay errors reach the room with or without a message or sequence", async () => {
    const { relay, socket, frames } = await open();
    try {
      socket.emit("message", { data: '{"t":"error","code":"rate-limited","seq":42}' });
      socket.emit("message", { data: '{"t":"error","code":"rate-limited"}' });
      socket.emit("message", { data: '{"t":"error","code":"too-big","message":"too big"}' });
      expect(frames).toEqual([
        { t: "error", code: "rate-limited", message: "", seq: 42 },
        { t: "error", code: "rate-limited", message: "" },
        { t: "error", code: "too-big", message: "too big" },
      ]);
    } finally {
      relay.stop();
    }
  });

  test("flooding backs off despite presence and resets only after a sustained connection", async () => {
    const { relay, sockets, statuses } = await open({ every: 2_000_000, wait: 1_000 });
    try {
      const warnings = mainWarnMock.mock.calls.length;
      for (const [index, delay] of [60_000, 120_000, 240_000, 60_000].entries()) {
        const socket = sockets[index];
        if (index > 0) socket?.emit("open");
        relay.healthy();
        if (index === 3) jest.advanceTimersByTime(10 * 60_000);

        socket?.emit("close", { code: CLOSE_FLOODING });
        expect(statuses.at(-1)).toBe("waiting");
        jest.advanceTimersByTime(delay - 1);
        await Promise.resolve();
        expect(sockets).toHaveLength(index + 1);
        jest.advanceTimersByTime(1);
        await Promise.resolve();
        expect(sockets).toHaveLength(index + 2);
      }
      expect(mainWarnMock.mock.calls.slice(warnings).map(([msg]) => msg)).toEqual([
        expect.stringContaining("code=4002 retryMs=60000"),
        expect.stringContaining("code=4002 retryMs=120000"),
        expect.stringContaining("code=4002 retryMs=240000"),
        expect.stringContaining("code=4002 retryMs=60000"),
      ]);
    } finally {
      relay.stop();
    }
  });

  test("incoming presence does not satisfy a client ping", async () => {
    const { relay, socket, sockets, frames } = await open();
    try {
      jest.advanceTimersByTime(heartbeat.every);
      socket.emit("message", { data: '{"t":"presence","self":"a","devices":[]}' });
      expect(frames).toHaveLength(1);
      jest.advanceTimersByTime(heartbeat.wait);
      expect(socket.closed).toBe(false);
      jest.advanceTimersByTime(heartbeat.every);
      await Promise.resolve();
      expect(socket.closed).toBe(true);
      expect(socket.closes).toEqual([[1000, "pong-timeout"]]);
      expect(sockets).toHaveLength(2);
    } finally {
      relay.stop();
    }
  });

  test("a buffered write reconnects when it stops draining even if every ping gets a pong", async () => {
    const { relay, socket, sockets } = await open({ every: 1_000, wait: 2_000 });
    try {
      const frame = { t: "send", to: "a", seq: 1, kid: 1, nonce: "", box: "" } as const;
      socket.bufferedAmount = 100;
      expect(relay.send(frame)).toBe(true);
      const beat = () => {
        jest.advanceTimersByTime(1_000);
        socket.emit("message", { data: RELAY_PONG });
      };
      for (let i = 0; i < 5; i++) beat();
      socket.bufferedAmount = 50;
      beat();
      for (let i = 0; i < SEND_BUFFER_STALL_MS / 1000 - 1; i++) beat();
      expect(socket.closed).toBe(false);
      beat();
      await Promise.resolve();
      expect(socket.closed).toBe(true);
      expect(socket.closes).toEqual([[1000, "send-buffer-stalled"]]);
      expect(sockets).toHaveLength(2);
    } finally {
      relay.stop();
    }
  });

  test("none is sent once the socket is let go", async () => {
    const { relay, socket } = await open();
    relay.stop();
    jest.advanceTimersByTime(3 * heartbeat.every);
    expect(socket.sent).toEqual([]);
  });
});

test("a stuck socket handshake follows the normal unreachable route and backoff", async () => {
  jest.useFakeTimers();
  const unreachable = jest.fn();
  const socket = new FakeSocket("wss://nexus.example/relay?ticket=t");
  const relay = new RelayConnection({
    url: async () => socket.url,
    socket: () => socket,
    onOpen: () => {},
    onFrame: () => {},
    onStatus: () => {},
    onSignedOut: () => {},
    unreachable,
    backoff: () => 60_000,
  });
  try {
    relay.start();
    await Promise.resolve();
    jest.advanceTimersByTime(SOCKET_OPEN_TIMEOUT_MS);
    expect(socket.closed).toBe(true);
    expect(unreachable).toHaveBeenCalledTimes(1);
    socket.emit("close", { code: 1006 });
    expect(unreachable).toHaveBeenCalledTimes(1);
  } finally {
    relay.stop();
    jest.useRealTimers();
  }
});

describe("relay failures for a bug report", () => {
  afterEach(() => jest.useRealTimers());

  function relayWith(url: () => Promise<string>, sockets: FakeSocket[]) {
    const failed = jest.fn();
    const relay = new RelayConnection({
      url,
      onOpen: () => {},
      onFrame: () => {},
      onStatus: () => {},
      onSignedOut: () => {},
      failed,
      socket: (address) => {
        const socket = new FakeSocket(address);
        sockets.push(socket);
        return socket;
      },
      backoff: () => 1_000,
      retryAfter: new SocketRetryAfter(Date.now),
    });
    return { relay, failed };
  }

  test("records a ticket refusal with its status, and a 429 as rate-limited", async () => {
    jest.useFakeTimers();
    const url = jest.fn(async () => "wss://nexus.example/relay?ticket=mock");
    url.mockRejectedValueOnce(new ServerError(500, "server_error", "POST /relay/ticket"));
    url.mockRejectedValueOnce(new ServerError(429, "rate_limited", "POST /relay/ticket", 1));
    const { relay, failed } = relayWith(url, []);
    try {
      relay.start();
      await Promise.resolve();
      jest.advanceTimersByTime(1_000);
      await Promise.resolve();
      expect(failed.mock.calls).toEqual([
        ["ticket-failed", 500],
        ["rate-limited", 429],
      ]);
    } finally {
      relay.stop();
    }
  });

  test("records a socket that never opened, one that closed and one that timed out", async () => {
    jest.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const { relay, failed } = relayWith(
      async () => "wss://nexus.example/relay?ticket=mock",
      sockets,
    );
    try {
      relay.start();
      await Promise.resolve();
      sockets[0]?.emit("close", { code: 1006 });
      jest.advanceTimersByTime(1_000);
      await Promise.resolve();
      sockets[1]?.emit("open");
      sockets[1]?.emit("close", { code: 1006 });
      await Promise.resolve();
      jest.advanceTimersByTime(SOCKET_OPEN_TIMEOUT_MS);
      expect(failed.mock.calls).toEqual([["open-failed"], ["socket-closed"], ["open-timeout"]]);
    } finally {
      relay.stop();
    }
  });

  test("records a replaced connection, and nothing for a stop or a sign-out", async () => {
    const sockets: FakeSocket[] = [];
    const { relay, failed } = relayWith(
      async () => "wss://nexus.example/relay?ticket=mock",
      sockets,
    );
    relay.start();
    await Promise.resolve();
    sockets[0]?.emit("open");
    sockets[0]?.emit("close", { code: CLOSE_REPLACED });
    relay.stop();
    relay.start();
    await Promise.resolve();
    sockets[1]?.emit("open");
    sockets[1]?.emit("close", { code: CLOSE_SIGNED_OUT });
    relay.stop();
    relay.start();
    await Promise.resolve();
    sockets[2]?.emit("open");
    relay.stop();
    sockets[2]?.emit("close", { code: 1000 });
    expect(failed.mock.calls).toEqual([["replaced"]]);
  });
});
