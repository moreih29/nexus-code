import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  goToInboxItem,
  goToNextWaiting,
  markInboxRead,
} from "../../../../../src/renderer/components/workbench/inbox-actions";
import * as ipc from "../../../../../src/renderer/ipc/client";
import type { RemoteInboxItem } from "../../../../../src/renderer/services/agent-sessions/inbox";
import { remoteInboxItems } from "../../../../../src/renderer/services/agent-view/remote-inbox";
import { useAgentViewStore } from "../../../../../src/renderer/state/stores/agent-view";
import { usePeerWorkspaceStore } from "../../../../../src/renderer/state/stores/peer-workspace";
import { useRemoteInboxStore } from "../../../../../src/renderer/state/stores/remote-inbox";
import { useRemoteViewStore } from "../../../../../src/renderer/state/stores/remote-view";
import type { RoomPeer } from "../../../../../src/shared/remote/room";

const peer = {
  id: "d1",
  name: "Work PC",
  platform: "win32",
  online: true,
  serves: ["sessions", "sessions.markSeen"],
} as RoomPeer;

function items(state: "needs-you" | "new-result"): RemoteInboxItem[] {
  return remoteInboxItems(
    "account",
    [
      {
        peer,
        workspaces: [{ id: "w1", name: "app", path: "/app" }],
        sessions: [
          { workspaceId: "w1", tabId: "t1", kind: "claude", title: "Build", state, since: 1 },
        ],
        consents: [],
      },
    ],
    () => "",
  );
}

let call: ReturnType<typeof spyOn<typeof ipc, "ipcCallResult">>;

beforeEach(() => {
  call = spyOn(ipc, "ipcCallResult").mockResolvedValue({ ok: true, value: [] } as never);
  usePeerWorkspaceStore.setState({ ...usePeerWorkspaceStore.getInitialState() }, true);
  useRemoteViewStore.setState({ targets: new Map() });
});

afterEach(() => {
  call.mockRestore();
  useRemoteInboxStore.setState({ items: [], results: null });
  usePeerWorkspaceStore.setState({ ...usePeerWorkspaceStore.getInitialState() }, true);
  useRemoteViewStore.setState({ targets: new Map() });
  useAgentViewStore.getState().setMode("workspace");
});

test("in the workspaces view, a remote request opens in its computer's workspace", () => {
  useAgentViewStore.getState().setMode("workspace");
  goToInboxItem(items("needs-you")[0] as RemoteInboxItem);
  const { active, views } = usePeerWorkspaceStore.getState();
  expect(active).toMatchObject({ deviceId: "d1", workspaceId: "w1" });
  expect(Object.values(views)[0]?.tabs).toMatchObject([
    { type: "peer.session", target: { tabId: "t1" } },
  ]);
});

test("in the agents view, the next waiting one opens there", async () => {
  useAgentViewStore.getState().setMode("agents");
  useRemoteInboxStore.setState({ items: items("needs-you") });
  await goToNextWaiting();
  expect([...useRemoteViewStore.getState().targets.values()]).toMatchObject([{ tabId: "t1" }]);
  expect(usePeerWorkspaceStore.getState().active).toBeNull();
});

test("marking all read reaches the other computer's results", () => {
  const seen: unknown[] = [];
  useRemoteInboxStore.setState({ results: { markSeen: (rows) => void seen.push(...rows) } });
  markInboxRead(items("new-result"));
  expect(seen).toMatchObject([{ deviceId: "d1", session: { tabId: "t1" }, hostReceipts: true }]);
});
