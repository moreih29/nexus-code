import { describe, expect, test } from "bun:test";
import i18next from "i18next";
import { act } from "react";
import type { ChatPanel } from "../../../../../packages/remote-protocol/src/view";
import { RemoteConsentCard } from "../../../../../src/renderer/components/agent-view/remote-consents";
import { peerProfileName } from "../../../../../src/renderer/components/agent-view/remote-profile-chip";
import { panelSummaryCounts } from "../../../../../src/renderer/components/agent-view/remote-side-panel";
import { RemoteTerminalAsk } from "../../../../../src/renderer/components/agent-view/remote-terminal-ask";
import { usageLineOf } from "../../../../../src/renderer/components/agent-view/remote-usage";
import { withTestDom } from "../../../../helpers/test-dom";

const button = (host: HTMLElement, label: string) =>
  Array.from(host.querySelectorAll("button")).find((node) => node.textContent === label) as
    | HTMLButtonElement
    | undefined;

describe("an answer whose call throws", () => {
  test("leaves a consent card answerable and says it failed", async () => {
    await withTestDom(async (host, root) => {
      await act(async () =>
        root.render(
          <RemoteConsentCard
            consent={{
              id: "c1",
              at: 1_000,
              expiresAt: 61_000,
              expiresInMs: 42_000,
              from: { workspaceId: "w-app", workspaceName: "app", tabId: "t1", name: "zsh" },
              workspaceId: "w1",
              change: { kind: "chatInput", detail: "hi" },
              eachTime: true,
              answerable: true,
            }}
            device="Work PC"
            workspaceName="api"
            onAnswer={() => Promise.reject(new Error("handler failed"))}
            onSettled={() => {}}
          />,
        ),
      );
      const deny = button(host, i18next.t("chat.permission.deny_send"));
      await act(async () => deny?.click());
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("handler failed");
      expect(button(host, i18next.t("chat.permission.deny_send"))?.disabled).toBe(false);
    });
  });

  test("leaves a terminal's question answerable and says it failed", async () => {
    await withTestDom(async (host, root) => {
      await act(async () =>
        root.render(
          <RemoteTerminalAsk
            ask={{ requestId: "r1", text: "Bash ls" }}
            onAnswer={() => Promise.reject(new Error("handler failed"))}
            onAnswered={() => {}}
          />,
        ),
      );
      const allow = button(host, i18next.t("agentList.permission.allow"));
      await act(async () => allow?.click());
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("handler failed");
      expect(button(host, i18next.t("agentList.permission.allow"))?.disabled).toBe(false);
    });
  });
});

test("a context window told as zero tokens shows no percentage", () => {
  const panel = { context: { usedTokens: 10, maxTokens: 0 } } as unknown as ChatPanel;
  expect(usageLineOf(panel)).toBeNull();
  expect(panelSummaryCounts(panel, []).contextPercent).toBeNull();
});

test("another computer's profile names are shown without format characters", () => {
  const t = i18next.t.bind(i18next) as never;
  expect(peerProfileName("work‮txt", t)).toBe("worktxt");
});
