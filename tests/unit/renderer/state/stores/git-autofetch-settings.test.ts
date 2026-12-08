import { beforeEach, describe, expect, it, mock } from "bun:test";

let refuse = false;

if (
  typeof window !== "undefined" &&
  typeof (window as Window & { addEventListener?: unknown }).addEventListener !== "function"
) {
  (window as Window & { addEventListener: () => void }).addEventListener = () => {};
}
if (
  typeof document !== "undefined" &&
  typeof (document as Document & { addEventListener?: unknown }).addEventListener !== "function"
) {
  (document as Document & { addEventListener: () => void }).addEventListener = () => {};
}

mock.module("../../../../../src/renderer/ipc/client", () => ({
  ipcCallResult: mock(async () =>
    refuse ? { ok: false, kind: "failed", message: "no scheduler" } : { ok: true, value: {} },
  ),
  unwrapGitResult: (result: { ok: boolean; value?: unknown }) => result.value,
  ipcListen: mock(() => () => {}),
  ipcStream: mock(() => ({ promise: Promise.resolve(undefined), onProgress: mock(() => {}) })),
}));

mock.module("../../../../../src/renderer/state/workspace-cleanup", () => ({
  registerWorkspaceCleanup: mock(() => () => {}),
}));

import { useGitStore } from "../../../../../src/renderer/state/stores/git";

const WORKSPACE_ID = "00000000-0000-0000-0000-000000000031";

function session() {
  const shown = useGitStore.getState().sessions.get(WORKSPACE_ID);
  if (!shown) throw new Error("no session");
  return shown;
}

describe("git store — autofetch settings the app could not apply", () => {
  beforeEach(() => {
    refuse = false;
    useGitStore.setState({ sessions: new Map() });
  });

  it("keeps the interval that is in effect when the new one is refused", async () => {
    await useGitStore.getState().setAutofetchInterval(WORKSPACE_ID, 3);
    expect(session().autofetchIntervalMin).toBe(3);
    refuse = true;
    await useGitStore.getState().setAutofetchInterval(WORKSPACE_ID, 0);
    expect(session().autofetchIntervalMin).toBe(3);
  });

  it("stays running when pausing is refused", async () => {
    refuse = true;
    await useGitStore.getState().pauseAutofetch(WORKSPACE_ID);
    expect(session().autofetchManualPaused).toBe(false);
  });

  it("stays paused when resuming is refused", async () => {
    await useGitStore.getState().pauseAutofetch(WORKSPACE_ID);
    refuse = true;
    await useGitStore.getState().resumeAutofetch(WORKSPACE_ID);
    expect(session().autofetchManualPaused).toBe(true);
  });
});
