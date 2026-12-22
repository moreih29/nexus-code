import { expect, jest, mock, spyOn, test } from "bun:test";
import type { SessionsUpdate } from "../../../../../packages/remote-protocol/src";
import * as toast from "../../../../../src/renderer/components/ui/toast";
import * as ipc from "../../../../../src/renderer/ipc/client";
import { remoteSessionKey } from "../../../../../src/renderer/services/agent-view/layout";
import {
  observePeerSessions,
  PEER_POLL_MS,
  PEER_WATCH_RENEW_MS,
  type PeerSessions,
  refreshPeerSessions,
} from "../../../../../src/renderer/services/remote/room";
import {
  type RemoteTarget,
  useRemoteViewStore,
} from "../../../../../src/renderer/state/stores/remote-view";
import { ipcErr, ipcOk } from "../../../../../src/shared/ipc/result";

test("a watched consent that times out is delisted with one notice for local observers", async () => {
  const consent = {
    id: "fresh",
    at: 1000,
    expiresAt: 121_000,
    expiresInMs: 120_000,
    from: { workspaceId: "a", tabId: "t" },
    workspaceId: "b",
    change: { kind: "tabClose" },
    eachTime: false,
    answerable: true,
  };
  const list = { sessions: [], workspaces: [], consents: [consent] };
  const call = spyOn(ipc, "ipcCallResult").mockResolvedValue(ipcOk({ ...list, watchId: "watch" }));
  let send: ((data: { deviceId: string; update: SessionsUpdate }) => void) | undefined;
  const listen = spyOn(ipc, "ipcListen").mockImplementation((_, __, receive) => {
    send = receive;
    return () => {};
  });
  const show = spyOn(toast, "showToast").mockReturnValue(1);
  const receive = mock((_sessions: PeerSessions) => {});
  const stopSidebar = observePeerSessions("d2", 0, receive);
  const stopPane = observePeerSessions("d2", 0, () => {});
  try {
    await Promise.resolve();
    const update: SessionsUpdate = {
      ...list,
      watchId: "watch",
      consents: [],
      consentResolutions: [{ id: "fresh", reason: "timeout" }],
    };
    send?.({ deviceId: "d2", update });
    send?.({ deviceId: "d2", update });
    expect(receive).toHaveBeenLastCalledWith({
      status: "ready",
      list: { ...list, consents: [], consentResolutions: update.consentResolutions },
    });
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith({ kind: "info", message: "Approval timed out" });
  } finally {
    stopSidebar();
    stopPane();
    await Promise.resolve();
    call.mockRestore();
    listen.mockRestore();
    show.mockRestore();
  }
});

test("the sidebar and panes share a device's sessions watch and refresh", async () => {
  const list = { sessions: [], workspaces: [] };
  const call = spyOn(ipc, "ipcCallResult").mockImplementation(async (_, method) =>
    ipcOk(method === "peerSessionsWatch" ? { ...list, watchId: "watch" } : list),
  );
  const listen = spyOn(ipc, "ipcListen").mockReturnValue(() => {});
  const sidebar = mock((_sessions: PeerSessions) => {});
  const pane = mock((_sessions: PeerSessions) => {});
  const closeSidebar = observePeerSessions("d2", 0, sidebar);
  await Promise.resolve();
  const closePane = observePeerSessions("d2", 0, pane);
  try {
    const initial = { status: "ready", list, requested: expect.any(Number) };
    expect(sidebar).toHaveBeenLastCalledWith(initial);
    expect(pane).toHaveBeenLastCalledWith(initial);
    expect(call.mock.calls).toEqual([["remote", "peerSessionsWatch", { deviceId: "d2" }]]);

    refreshPeerSessions("d2");
    refreshPeerSessions("d2");
    await Bun.sleep(0);
    expect(sidebar).toHaveBeenCalledTimes(2);
    expect(pane).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]).toEqual(["remote", "peerSessions", { deviceId: "d2" }]);

    closeSidebar();
    expect(call).toHaveBeenCalledTimes(2);
  } finally {
    closePane();
    await Promise.resolve();
    expect(call.mock.calls[2]).toEqual([
      "remote",
      "peerSessionsUnwatch",
      { deviceId: "d2", watchId: "watch" },
    ]);
    call.mockRestore();
    listen.mockRestore();
  }
});

test("a watch is taken again every thirty seconds, so a lost one comes back", async () => {
  jest.useFakeTimers();
  const answers = [
    { sessions: [], workspaces: [], watchId: "w1" },
    null,
    { sessions: [], workspaces: [], watchId: "w2" },
  ];
  let asked = 0;
  const call = spyOn(ipc, "ipcCallResult").mockImplementation(async (_, method) => {
    if (method !== "peerSessionsWatch") return ipcOk({ sessions: [], workspaces: [] });
    const answer = answers[Math.min(asked++, 2)];
    return answer ? ipcOk(answer) : ipcErr("unavailable", "gone");
  });
  const listen = spyOn(ipc, "ipcListen").mockReturnValue(() => {});
  const take = mock((_sessions: PeerSessions) => {});
  const close = observePeerSessions("d2", 0, take);
  const methods = () => call.mock.calls.map(([, method]) => method);
  const pass = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };
  try {
    await pass(0);
    expect(methods()).toEqual(["peerSessionsWatch"]);
    await pass(PEER_WATCH_RENEW_MS);
    expect(methods().slice(1)).toEqual([
      "peerSessionsUnwatch",
      "peerSessionsWatch",
      "peerSessions",
    ]);
    await pass(PEER_POLL_MS);
    expect(methods().at(-1)).toBe("peerSessions");
    await pass(PEER_WATCH_RENEW_MS - PEER_POLL_MS);
    const after = methods().length;
    await pass(PEER_POLL_MS);
    expect(methods()).toHaveLength(after);
    expect(take).toHaveBeenLastCalledWith(expect.objectContaining({ status: "ready" }));
  } finally {
    close();
    await Promise.resolve();
    jest.useRealTimers();
    call.mockRestore();
    listen.mockRestore();
  }
});

test("switching between workspace and agent sidebars keeps one sessions watch", async () => {
  const list = { sessions: [], workspaces: [] };
  const call = spyOn(ipc, "ipcCallResult").mockImplementation(async () =>
    ipcOk({ ...list, watchId: "watch" }),
  );
  const listen = spyOn(ipc, "ipcListen").mockReturnValue(() => {});
  const workspace = observePeerSessions("d2", 0, () => {});
  let agent: (() => void) | undefined;
  try {
    await Promise.resolve();
    workspace();
    const receive = mock((_sessions: PeerSessions) => {});
    agent = observePeerSessions("d2", 0, receive);
    await Promise.resolve();
    expect(call.mock.calls).toEqual([["remote", "peerSessionsWatch", { deviceId: "d2" }]]);
    expect(receive).toHaveBeenCalledWith({ status: "ready", list, requested: expect.any(Number) });
  } finally {
    workspace();
    agent?.();
    await Promise.resolve();
    call.mockRestore();
    listen.mockRestore();
  }
});

test("releasing a watch twice leaves its replacement shared by new observers", async () => {
  const list = { sessions: [], workspaces: [] };
  let watchCount = 0;
  const call = spyOn(ipc, "ipcCallResult").mockImplementation(async (_, method) =>
    ipcOk(method === "peerSessionsWatch" ? { ...list, watchId: `watch-${++watchCount}` } : {}),
  );
  const listen = spyOn(ipc, "ipcListen").mockReturnValue(() => {});
  const release = observePeerSessions("d2", 0, () => {});
  let releaseReplacement: (() => void) | undefined;
  let releaseAdditional: (() => void) | undefined;
  try {
    await Promise.resolve();
    release();
    await Promise.resolve();
    releaseReplacement = observePeerSessions("d2", 0, () => {});
    await Promise.resolve();

    release();
    const additional = mock((_sessions: PeerSessions) => {});
    releaseAdditional = observePeerSessions("d2", 0, additional);
    expect(additional).toHaveBeenCalledWith({
      status: "ready",
      list,
      requested: expect.any(Number),
    });
    expect(call.mock.calls).toEqual([
      ["remote", "peerSessionsWatch", { deviceId: "d2" }],
      ["remote", "peerSessionsUnwatch", { deviceId: "d2", watchId: "watch-1" }],
      ["remote", "peerSessionsWatch", { deviceId: "d2" }],
    ]);
  } finally {
    releaseAdditional?.();
    releaseReplacement?.();
    release();
    await Promise.resolve();
    call.mockRestore();
    listen.mockRestore();
  }
});

test("a watched list marks an already open terminal as ended without a sidebar row", async () => {
  const target: RemoteTarget = {
    deviceId: "d2",
    deviceName: "Work PC",
    workspaceId: "w1",
    workspaceName: "api",
    path: "/src/api",
    tabId: "t1",
    kind: "terminal",
    title: "Claude",
    state: "needs-you",
    ask: { requestId: "ask", text: "Bash" },
  };
  const key = remoteSessionKey(target);
  const { targets } = useRemoteViewStore.getState();
  useRemoteViewStore.setState({ targets: new Map([[key, target]]) });
  const call = spyOn(ipc, "ipcCallResult").mockImplementation(async (_, method) =>
    ipcOk(
      method === "peerSessionsWatch"
        ? {
            watchId: "watch",
            sessions: [
              { workspaceId: "w1", tabId: "t1", kind: "terminal", title: "Claude", state: "ended" },
            ],
            workspaces: [],
          }
        : {},
    ),
  );
  const listen = spyOn(ipc, "ipcListen").mockReturnValue(() => {});
  const stop = observePeerSessions(target.deviceId, 0, () => {});
  try {
    await Promise.resolve();
    const updated = useRemoteViewStore.getState().targets.get(key);
    expect(updated?.state).toBe("ended");
    expect(updated).not.toHaveProperty("ask");
  } finally {
    stop();
    await Promise.resolve();
    call.mockRestore();
    listen.mockRestore();
    useRemoteViewStore.setState({ targets });
  }
});
