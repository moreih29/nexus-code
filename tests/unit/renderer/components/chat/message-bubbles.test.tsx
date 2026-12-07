import { describe, expect, test } from "bun:test";
import { act } from "react";
import { AttachedFile } from "../../../../../src/renderer/components/chat/message-attachments";
import { ReceivedBubble } from "../../../../../src/renderer/components/chat/message-bubbles";
import { withTestDom } from "../../../../helpers/test-dom";

describe("an attached folder", () => {
  test("shows the folder's own name", async () => {
    await withTestDom(async (host, root) => {
      await act(async () => root.render(<AttachedFile path="src/lib/" namedOnly={false} />));
      expect(host.textContent).toBe("lib");
    });
  });

  test("shows a Windows folder's own name", async () => {
    await withTestDom(async (host, root) => {
      await act(async () =>
        root.render(<AttachedFile path={"C:\\work\\app\\"} namedOnly={false} />),
      );
      expect(host.textContent).toBe("app");
    });
  });
});

describe("a message relayed from another computer", () => {
  test("names the computer and the tab without control characters", async () => {
    await withTestDom(async (host, root) => {
      await act(async () =>
        root.render(
          <ReceivedBubble
            item={{
              kind: "received",
              key: "r1",
              text: "hello",
              from: {
                kind: "tab",
                name: "build\nlog",
                workspaceId: "w1",
                tabId: "t1",
                device: { id: "d1", name: "Work\u202ePC" },
              },
            }}
          />,
        ),
      );
      const label = host.querySelector("button")?.textContent ?? "";
      expect(label).toBe("WorkPC · build log");
    });
  });
});
