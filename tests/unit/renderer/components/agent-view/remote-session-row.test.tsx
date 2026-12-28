import { expect, test } from "bun:test";
import { act } from "react";
import type { RemoteSession } from "../../../../../packages/remote-protocol/src/rpc";
import {
  RemoteSessionRow,
  RemoteStateGlyph,
} from "../../../../../src/renderer/components/agent-view/remote-session-row";
import { withTestDom } from "../../../../helpers/test-dom";

const session: RemoteSession = {
  workspaceId: "w1",
  tabId: "t1",
  kind: "terminal",
  agent: "claude",
  title: "Claude Code",
  state: "needs-you",
};

test("a session that needs input without a request shows the sign a local one shows", async () => {
  await withTestDom(async (host, root) => {
    await act(async () => root.render(<RemoteSessionRow session={session} deviceId="d" />));
    expect(host.querySelectorAll('[data-wait="question"]')).toHaveLength(1);
  });
});

test("a request is drawn as its tool and target", async () => {
  const waiting = { kind: "permission", text: "Bash touch a.txt" } as const;
  await withTestDom(async (host, root) => {
    await act(async () =>
      root.render(<RemoteSessionRow session={{ ...session, waiting }} deviceId="d" />),
    );
    expect(host.querySelectorAll('[data-wait="permission"]')).toHaveLength(1);
    expect(host.querySelector(".font-mono")?.textContent).toBe("touch a.txt");
  });
});

test("a tab's glyph names the program, and an idle tab has none", async () => {
  await withTestDom(async (host, root) => {
    await act(async () =>
      root.render(<RemoteStateGlyph target={{ kind: "codex", status: "error" }} />),
    );
    expect(host.querySelector("[aria-label]")?.getAttribute("aria-label")).toContain("Codex");
    await act(async () =>
      root.render(<RemoteStateGlyph target={{ kind: "codex", status: "idle" }} />),
    );
    expect(host.querySelectorAll("[aria-label]")).toHaveLength(0);
  });
});
