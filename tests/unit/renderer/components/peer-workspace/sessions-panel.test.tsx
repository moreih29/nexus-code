import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PeerSessionsPanel } from "../../../../../src/renderer/components/peer-workspace/sessions-panel";

test("an offline computer is named without format characters while its sessions load", () => {
  const html = renderToStaticMarkup(
    <PeerSessionsPanel
      target={{
        accountKey: "account",
        deviceId: "d1",
        deviceName: "Work PC",
        platform: "darwin",
        workspaceId: "w1",
        workspace: { id: "w1", name: "api", path: "/src/api" },
      }}
      peer={{ id: "d1", name: "Work‮PC", platform: "darwin", online: false }}
    />,
  );
  expect(html).toContain("WorkPC");
  expect(html).not.toContain("‮");
});
