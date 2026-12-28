import { describe, expect, test } from "bun:test";
import i18next from "i18next";
import { act } from "react";
import type { RemoteSession } from "../../../../../packages/remote-protocol/src/rpc";
import {
  peerPathFace,
  peerSessionFace,
} from "../../../../../src/renderer/components/peer-workspace/tab-face";
import type { PeerSessionTab } from "../../../../../src/renderer/state/stores/peer-workspace";
import { withTestDom } from "../../../../helpers/test-dom";

const t = i18next.t.bind(i18next);

function sessionTab(over: Partial<PeerSessionTab["target"]> = {}): PeerSessionTab {
  return {
    type: "peer.session",
    target: {
      deviceId: "d",
      deviceName: "Mac",
      workspaceId: "w",
      workspaceName: "app",
      path: "/app",
      tabId: "t1",
      kind: "claude",
      title: "Fix the build",
      state: "idle",
      profile: "default",
      ...over,
    },
  };
}

function session(over: Partial<RemoteSession> = {}): RemoteSession {
  return {
    workspaceId: "w",
    tabId: "t1",
    kind: "claude",
    title: "Fix the build",
    state: "idle",
    profile: "default",
    ...over,
  };
}

async function shown(face: React.ReactNode, check: (host: HTMLElement) => void) {
  await withTestDom(async (host, root) => {
    await act(async () => root.render(<div>{face}</div>));
    check(host as unknown as HTMLElement);
  });
}

describe("a tab of another computer's workspace", () => {
  test("shows the goal and the profile a local tab shows", async () => {
    const sessions = [
      session({ goal: { objective: "Ship it", status: "active", running: false } }),
      session({ tabId: "t2", profile: "work" }),
    ];
    await shown(peerSessionFace(t, sessionTab(), sessions).face, (host) => {
      expect(host.querySelectorAll('[data-testid="tab-goal-badge"]')).toHaveLength(1);
      expect(host.querySelectorAll('[data-testid="tab-profile"]')).toHaveLength(1);
    });
  });

  test("leaves the profile out where that computer uses only one", async () => {
    await shown(peerSessionFace(t, sessionTab(), [session()]).face, (host) => {
      expect(host.querySelectorAll('[data-testid="tab-profile"]')).toHaveLength(0);
    });
  });

  test("names the conversation that opened it", async () => {
    const sessions = [
      session({ openedBy: { workspaceId: "w", tabId: "t2" } }),
      session({ tabId: "t2", title: "Release" }),
    ];
    await shown(peerSessionFace(t, sessionTab(), sessions).face, (host) => {
      expect(host.querySelector("[title]")?.getAttribute("title")).toContain("Release");
    });
  });

  test("marks a changed file's name and compares as a local diff tab does", async () => {
    const tab = { type: "peer.diff", path: "a.txt", side: "unstaged", unstaged: "M" } as const;
    const face = peerPathFace(tab, "a.txt", ["src", null], "red");
    expect(face.suffix).toBe("src · INDEX..WORKING");
    await shown(face.face, (host) => {
      expect(host.textContent).toBe("a.txt · src · INDEX..WORKING");
      expect(host.querySelector("[title]")?.getAttribute("style")).toContain("red");
    });
  });
});
