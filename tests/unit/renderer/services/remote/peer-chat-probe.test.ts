import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as React from "react";
import type { ChatPage } from "../../../../../packages/remote-protocol/src";
import * as ipc from "../../../../../src/renderer/ipc/client";
import { ECHO_WAIT_MS, usePeerChat } from "../../../../../src/renderer/services/remote/peer-chat";
import { peerChatSent } from "../../../../../src/renderer/services/remote/peer-chat-sent";
import { ALIVE_MS } from "../../../../../src/renderer/services/remote/peer-watch";
import * as room from "../../../../../src/renderer/services/remote/room";
import { ipcOk } from "../../../../../src/shared/ipc/result";

const deviceId = "desktop";
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const TOTAL = 683;
const LOADED = 500;
const FIVE_MINUTES = 300_000;

function mount(hook: () => void) {
  const values: unknown[] = [];
  let index = 0;
  let lastDeps: React.DependencyList | undefined;
  let cleanup: ReturnType<React.EffectCallback>;
  let apply: (() => void) | undefined;
  const dispatcher = {
    useState(initial: unknown) {
      const slot = index++;
      if (!(slot in values)) values[slot] = initial;
      return [
        values[slot],
        (next: unknown) => {
          values[slot] = typeof next === "function" ? next(values[slot]) : next;
        },
      ];
    },
    useRef(initial: unknown) {
      const slot = index++;
      values[slot] ??= { current: initial };
      return values[slot];
    },
    useCallback: (callback: unknown) => callback,
    useEffect(effect: React.EffectCallback, deps: React.DependencyList) {
      if (lastDeps && deps.every((next, i) => Object.is(next, lastDeps?.[i]))) return;
      apply = () => {
        cleanup?.();
        lastDeps = deps;
        cleanup = effect();
      };
    },
  };
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: {
        H: typeof dispatcher | null;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  return {
    render() {
      index = 0;
      apply = undefined;
      const previous = internals.H;
      internals.H = dispatcher;
      try {
        hook();
      } finally {
        internals.H = previous;
      }
      const commit = apply as (() => void) | undefined;
      commit?.();
    },
    unmount() {
      cleanup?.();
      cleanup = undefined;
    },
  };
}

function assistant(index: number) {
  return {
    kind: "assistant",
    key: `a${index}`,
    messageId: `m${index}`,
    at: index,
    blocks: [
      {
        type: "text",
        text: `Reply ${index}: ${"the build passed and the notes are up to date. ".repeat(14)}`,
      },
      { type: "tool", toolUseId: `t${index}` },
    ],
  };
}

function pageOf(total: number, limit: number): ChatPage {
  const start = Math.max(0, total - limit);
  const items = Array.from({ length: total - start }, (_, i) => assistant(start + i));
  return {
    status: {
      agent: "claude",
      title: "Chat",
      running: false,
      process: "running",
      turn: null,
      streaming: null,
      permissions: [],
    },
    start,
    total,
    items,
    tools: Object.fromEntries(
      items.map((item) => [
        item.blocks[1]?.type === "tool" ? (item.blocks[1] as { toolUseId: string }).toolUseId : "",
        {
          toolUseId: (item.blocks[1] as { toolUseId: string }).toolUseId,
          name: "Read",
          displayName: "Read",
          input: { file_path: "/repo/notes.md" },
          status: "done",
          parentToolUseId: null,
        },
      ]),
    ),
    tasks: {},
    agentItems: {},
  } as unknown as ChatPage;
}

let now: number;
let intervals: { delay: number | undefined; run: () => void }[];
let echoWaits: (() => void)[];
let updates: ((event: { deviceId: string; update: unknown }) => void) | undefined;
let reads: { limit: number; bytes: number }[];
let watches: number;
let watchLimits: (number | undefined)[];
let hostTotal: number;
let pageHidden: boolean;
let shownListeners: (() => void)[];
const restore: (() => void)[] = [];

beforeEach(() => {
  now = 1_000_000;
  intervals = [];
  echoWaits = [];
  updates = undefined;
  reads = [];
  watches = 0;
  watchLimits = [];
  hostTotal = TOTAL;
  pageHidden = false;
  shownListeners = [];
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const roomSpy = spyOn(room, "useRemoteRoom").mockImplementation(() => ({
    status: "online",
    peers: [{ id: deviceId, name: "Peer", platform: "linux", online: true, rejoins: 0 }],
  }));
  const listen = spyOn(ipc, "ipcListen").mockImplementation(((
    _channel: string,
    _event: string,
    callback: typeof updates,
  ) => {
    updates = callback;
    return () => {
      updates = undefined;
    };
  }) as unknown as typeof ipc.ipcListen);
  const calls = spyOn(ipc, "ipcCallResult").mockImplementation((async (
    _channel: string,
    method: string,
    args: { limit?: number },
  ) => {
    if (method === "peerChatWatch") {
      watches++;
      watchLimits.push(args.limit);
      return ipcOk({ ...pageOf(hostTotal, args.limit ?? LOADED), watchId: `w${watches}` });
    }
    if (method === "peerChat") {
      const page = pageOf(hostTotal, args.limit ?? LOADED);
      reads.push({ limit: args.limit ?? LOADED, bytes: JSON.stringify(page).length });
      return ipcOk(page);
    }
    return ipcOk(undefined);
  }) as unknown as typeof ipc.ipcCallResult);
  const realInterval = globalThis.setInterval;
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, delay?: number, ...args: unknown[]) => {
    if (delay === ECHO_WAIT_MS) {
      echoWaits.push(run);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }
    return realTimeout(run, delay, ...args);
  }) as typeof setTimeout;
  globalThis.setInterval = ((run: () => void, delay?: number, ...args: unknown[]) => {
    if (delay !== ALIVE_MS) return realInterval(run, delay, ...args);
    intervals.push({ delay, run });
    return 0 as unknown as ReturnType<typeof setInterval>;
  }) as typeof setInterval;
  const hadDocument = "document" in globalThis;
  const realDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    get visibilityState() {
      return pageHidden ? "hidden" : "visible";
    },
    addEventListener: (_: string, listener: () => void) => shownListeners.push(listener),
    removeEventListener: (_: string, listener: () => void) => {
      shownListeners = shownListeners.filter((other) => other !== listener);
    },
  };
  restore.push(
    () => clock.mockRestore(),
    () => roomSpy.mockRestore(),
    () => listen.mockRestore(),
    () => calls.mockRestore(),
    () => {
      globalThis.setInterval = realInterval;
      globalThis.setTimeout = realTimeout;
      if (hadDocument) (globalThis as { document?: unknown }).document = realDocument;
      else delete (globalThis as { document?: unknown }).document;
    },
  );
});

afterEach(() => {
  for (const undo of restore.splice(0)) undo();
});

async function openChat(tabId: string) {
  const view = mount(() => {
    usePeerChat({ deviceId, workspaceId: "repo", tabId }, true);
  });
  view.render();
  await settled();
  view.render();
  return view;
}

async function waitIdle(ms: number) {
  const alive = intervals.filter((interval) => interval.delay === ALIVE_MS);
  for (let passed = 0; passed < ms; passed += ALIVE_MS) {
    now += ALIVE_MS;
    for (const interval of alive) interval.run();
    await settled();
  }
}

const sum = (list: { bytes: number }[]) => list.reduce((total, read) => total + read.bytes, 0);

test.each([
  { chats: 1, reads: 11, items: 11, maxBytes: 20_000 },
  { chats: 3, reads: 33, items: 33, maxBytes: 60_000 },
])("$chats quiet chat(s) shown for five minutes read $reads small pages", async ({
  chats,
  reads: count,
  items,
  maxBytes,
}) => {
  const views = [];
  for (let i = 0; i < chats; i++) views.push(await openChat(`chat-${i}`));
  await waitIdle(FIVE_MINUTES);
  expect(reads.length).toBe(count);
  expect(reads.reduce((total, read) => total + read.limit, 0)).toBe(items);
  expect(sum(reads)).toBeLessThan(maxBytes);
  expect(watches).toBe(chats);
  for (const view of views) view.unmount();
});

test.each([
  {
    name: "an update to the last item checks from that item once",
    update: {
      status: undefined,
      items: [{ index: TOTAL - 1, item: assistant(TOTAL - 1) }],
      tools: {},
    },
    first: 1,
  },
  {
    name: "a reply three items back checks those three items once",
    update: {
      status: undefined,
      items: [{ index: TOTAL - 3, item: assistant(TOTAL - 3) }],
      tools: {},
    },
    first: 3,
  },
  {
    name: "a tool no shown item names checks the whole loaded page once",
    update: {
      status: undefined,
      items: [],
      tools: {
        elsewhere: {
          toolUseId: "elsewhere",
          name: "Bash",
          displayName: "Bash",
          input: {},
          status: "done",
          parentToolUseId: null,
        },
      },
    },
    first: LOADED,
  },
])("$name", async ({ update, first }) => {
  const view = await openChat("chat");
  updates?.({
    deviceId,
    update: {
      watchId: "w1",
      rev: 1,
      total: TOTAL,
      tasks: {},
      agentItems: {},
      ...update,
    },
  });
  await waitIdle(ALIVE_MS * 2);
  expect(reads.map((read) => read.limit)).toEqual([first, 1]);
  view.unmount();
});

test("a hidden window reads nothing, then checks once when shown again", async () => {
  const view = await openChat("chat");
  pageHidden = true;
  await waitIdle(FIVE_MINUTES);
  expect(reads).toEqual([]);
  pageHidden = false;
  for (const shown of shownListeners) shown();
  await settled();
  expect(reads.map((read) => read.limit)).toEqual([1]);
  view.unmount();
});

test("a probe that finds a message the watch missed watches again with the loaded page", async () => {
  const view = await openChat("chat");
  hostTotal = TOTAL + 1;
  await waitIdle(ALIVE_MS);
  view.render();
  await settled();
  expect(reads.map((read) => read.limit)).toEqual([1]);
  expect(watchLimits).toEqual([undefined, LOADED]);
  view.unmount();
});

test.each([
  {
    name: "a send with no echo from a silent watch checks at once and watches again",
    echo: false,
    reads: [1],
    watched: 2,
  },
  { name: "a send whose echo arrives reads nothing more", echo: true, reads: [], watched: 1 },
])("$name", async ({ echo, reads: expected, watched }) => {
  const view = await openChat("chat");
  now += 1_000;
  const since = now;
  hostTotal = TOTAL + 1;
  peerChatSent({ deviceId, workspaceId: "repo", tabId: "chat" }, since);
  if (echo) {
    now += 200;
    updates?.({
      deviceId,
      update: {
        watchId: "w1",
        rev: 1,
        total: TOTAL + 1,
        items: [
          {
            index: TOTAL,
            item: {
              kind: "user",
              key: "u",
              text: "Is the build green?",
              images: [],
              state: "sent",
              at: now,
            },
          },
        ],
        tools: {},
        tasks: {},
        agentItems: {},
      },
    });
  }
  now += ECHO_WAIT_MS;
  for (const wait of echoWaits.splice(0)) wait();
  await settled();
  view.render();
  await settled();
  expect(reads.map((read) => read.limit)).toEqual(expected);
  expect(watches).toBe(watched);
  view.unmount();
});
