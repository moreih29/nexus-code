import { describe, expect, test } from "bun:test";
import i18next from "i18next";
import { act } from "react";
import { SessionSidePanel } from "../../../../../src/renderer/components/chat/session-side-panel";
import { emptyTabState } from "../../../../../src/renderer/services/chat/store";
import { withTestDom } from "../../../../helpers/test-dom";

async function panelText(cwd: string): Promise<string> {
  let text = "";
  await withTestDom(async (host, root) => {
    await act(async () =>
      root.render(
        <SessionSidePanel
          scope={{
            agent: "claude",
            foldKey: "remote:d:w:t",
            computer: "Mac",
            cwd,
            rootPath: "/app",
            workspaceId: "w",
            profile: undefined,
          }}
          panel={undefined}
          model={emptyTabState().model}
          controls={false}
          onShowAgent={() => {}}
          branch="topic"
        />,
      ),
    );
    text = host.textContent ?? "";
  });
  return text;
}

describe("the side panel's branch", () => {
  test("is the workspace's while the conversation runs inside it", async () => {
    expect(await panelText("/app/src")).toContain(`${i18next.t("chat.panel.env.branch")}topic`);
  });

  test("is left out for a conversation that runs elsewhere", async () => {
    expect(await panelText("/other")).not.toContain("topic");
  });
});
