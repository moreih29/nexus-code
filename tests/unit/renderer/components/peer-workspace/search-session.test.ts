import { beforeEach, expect, test } from "bun:test";
import {
  type PeerWorkspaceTarget,
  peerTargetId,
  usePeerWorkspaceStore,
} from "../../../../../src/renderer/state/stores/peer-workspace";
import {
  EMPTY_SEARCH_OPTIONS,
  SearchFailure,
  type SearchRun,
  useSearchStore,
} from "../../../../../src/renderer/state/stores/search";

const LOCAL = "00000000-0000-0000-0000-0000000000aa";
const peer = peerTargetId({
  deviceId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
} as PeerWorkspaceTarget);

const found: SearchRun = async (_query, { onProgress }) => {
  onProgress([
    { relPath: "a.ts", matches: [{ range: { line: 0, startCol: 0, endCol: 1 }, preview: "x" }] },
  ]);
  return { limitHit: true, filesScanned: 1, matchesFound: 1, elapsedMs: 1 };
};

const session = (id: string) => useSearchStore.getState().sessions.get(id);

async function search(id: string, run: SearchRun) {
  useSearchStore.getState().startSearch(id, "x", EMPTY_SEARCH_OPTIONS, run);
  await Bun.sleep(0);
}

beforeEach(() => {
  useSearchStore.setState({ sessions: new Map(), expandedDirsByWorkspace: new Map() });
});

test("a given run fills the same session a local search does", async () => {
  await search(peer, found);
  expect(session(peer)).toMatchObject({ status: "done", limitHit: true, matchesFound: 1 });
  expect(session(peer)?.results[0]?.relPath).toBe("a.ts");
});

test("a failed run keeps its kind until the next search", async () => {
  await search(peer, async () => {
    throw new SearchFailure("unsupported", "old");
  });
  expect(session(peer)).toMatchObject({ status: "error", errorKind: "unsupported" });
  await search(peer, found);
  expect(session(peer)?.errorKind).toBeUndefined();
});

test("another account drops searches of other computers and keeps local ones", async () => {
  usePeerWorkspaceStore.getState().setAccount("first");
  await search(peer, found);
  await search(LOCAL, found);
  usePeerWorkspaceStore.getState().setAccount("second");
  expect(session(peer)).toBeUndefined();
  expect(session(LOCAL)?.status).toBe("done");
});
