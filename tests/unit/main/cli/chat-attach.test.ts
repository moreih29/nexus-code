import { describe, expect, test } from "bun:test";
import { MAX_BYTES_CHUNK } from "../../../../packages/remote-protocol/src";
import { CLI_COMMANDS } from "../../../../src/main/features/cli/commands";
import type { CliCaller, CliDevice } from "../../../../src/main/features/cli/context";
import { runCli } from "../../../../src/main/features/cli/registry";
import {
  APP,
  contextFor,
  type FakeApp,
  FIX,
  fakeApp,
  NEW_TAB,
  READABLE,
  SHELL_TAB,
} from "./fake-services";

const SELF = "3f2a91c0-0000-4000-8000-000000000001";
const MINI = "9b1e44d2-0000-4000-8000-000000000002";
const SITE = "dddddddd-0000-4000-8000-0000000000aa";
const REVIEW = "1a2b3c4d-0000-4000-8000-0000000000bb";
const OPENED = "77777777-0000-4000-8000-000000000077";
const USER: CliCaller = { workspaceId: APP, tabId: SHELL_TAB };
const GIF = "GIF89a\u0001\u0000\u0001\u0000";

function nexus(app: FakeApp, argv: string[]) {
  return runCli(CLI_COMMANDS, contextFor(app, argv, USER));
}

function uiCalls(app: FakeApp, op: string): Record<string, unknown>[] {
  return app.uiCalls.filter((c) => c.op === op).map((c) => c.args as Record<string, unknown>);
}

function asked(app: FakeApp, method: string): Record<string, unknown>[] {
  return app.peers.requests
    .filter((r) => r.method === method)
    .map((r) => r.params as Record<string, unknown>);
}

function withNewChat(): FakeApp {
  const app = fakeApp();
  app.chats.set(NEW_TAB, { info: { agent: "claude", state: "idle" }, entries: [], tools: [] });
  return app;
}

function withPeer(): FakeApp {
  const app = fakeApp();
  const device = (over: Partial<CliDevice> & Pick<CliDevice, "id" | "name">): CliDevice => ({
    platform: "macos",
    self: false,
    online: true,
    serves: [],
    ...over,
  });
  app.peers.devices = [
    device({ id: SELF, name: "MacBook", self: true }),
    device({
      id: MINI,
      name: "Mac mini",
      serves: ["sessions", "chat.read", "agents", "agents.cli"],
      schema: "0.44.0",
    }),
  ];
  let uploads = 0;
  let attached = 0;
  const handlers: Record<string, (params: Record<string, unknown>) => unknown> = {
    "sessions.list": () => ({
      workspaces: [{ id: SITE, name: "site", path: "/Users/me/site" }],
      sessions: [
        { workspaceId: SITE, tabId: REVIEW, kind: "claude", title: "Review", state: "idle" },
      ],
    }),
    "chat.upload.begin": () => ({ uploadId: `up-${++uploads}` }),
    "chat.upload.chunk": () => ({ ok: true }),
    "chat.upload.end": (params) => ({ attachmentId: `file-${params.uploadId}` }),
    "chat.attach": () => ({ attachmentId: `image-${++attached}` }),
    "chat.send": () => ({ at: 1 }),
    "chat.new": () => ({ tabId: OPENED }),
    "worktree.new": () => ({ workspaceId: FIX, tabId: OPENED, start: { agent: "codex" } }),
  };
  app.peers.answer = async (_d, method, params) => {
    const handler = handlers[method];
    if (!handler) throw new Error(`no answer for ${method}`);
    return handler(params as Record<string, unknown>);
  };
  return app;
}

describe("--file and --image to another computer", () => {
  test("chat send uploads each file in pieces, then sends their ids with the message", async () => {
    const app = withPeer();
    const big = Buffer.alloc(MAX_BYTES_CHUNK + 10, 7);
    READABLE["/w/app/big.bin"] = big.toString("latin1");
    READABLE["/w/app/plan.md"] = "# Plan";
    READABLE["/w/app/shot.gif"] = GIF;
    const result = await nexus(app, [
      "chat",
      "send",
      "Review",
      "see these",
      "--device",
      "Mac mini",
      "--file",
      "big.bin",
      "--file",
      "plan.md",
      "--image",
      "shot.gif",
    ]);
    expect(result.stderr).toBe("");
    expect(asked(app, "chat.upload.begin")).toMatchObject([
      { workspaceId: SITE, tabId: REVIEW, name: "big.bin", size: big.length },
      { workspaceId: SITE, tabId: REVIEW, name: "plan.md", size: 6 },
    ]);
    expect(asked(app, "chat.upload.chunk").map((p) => [p.uploadId, p.offset])).toEqual([
      ["up-1", 0],
      ["up-1", MAX_BYTES_CHUNK],
      ["up-2", 0],
    ]);
    expect(asked(app, "chat.upload.begin").every((p) => p.from !== undefined)).toBe(true);
    const followUps = [...asked(app, "chat.upload.chunk"), ...asked(app, "chat.upload.end")];
    expect(followUps.some((p) => "from" in p)).toBe(false);
    expect(asked(app, "chat.attach")).toMatchObject([{ mediaType: "image/gif" }]);
    expect(asked(app, "chat.send")[0]).toMatchObject({
      text: "see these",
      attachments: ["image-1", "file-up-1", "file-up-2"],
    });
  });

  test("chat send asks to update a computer that cannot take files from agents", async () => {
    const app = withPeer();
    const mini = app.peers.devices.find((d) => d.id === MINI);
    if (mini) Object.assign(mini, { schema: "0.43.0" });
    READABLE["/w/app/plan.md"] = "# Plan";
    const result = await nexus(app, [
      "chat",
      "send",
      "Review",
      "x",
      "--device",
      "Mac mini",
      "--file",
      "plan.md",
    ]);
    expect(result.exitCode).toBe(3);
    expect(result.stderr).toContain('Update NexusCode on "Mac mini" to send files there');
    expect(app.peers.requests.some((r) => r.method.startsWith("chat."))).toBe(false);
  });

  test("chat send refuses more than four attachments before sending anything", async () => {
    const app = withPeer();
    for (const name of ["a", "b", "c", "d", "e"]) READABLE[`/w/app/${name}.txt`] = name;
    const files = ["a", "b", "c", "d", "e"].flatMap((name) => ["--file", `${name}.txt`]);
    const result = await nexus(app, [
      "chat",
      "send",
      "Review",
      "x",
      "--device",
      "Mac mini",
      ...files,
    ]);
    expect(result.stderr).toContain("at most 4 attachments");
    expect(app.peers.requests.some((r) => r.method.startsWith("chat."))).toBe(false);
  });

  test("chat new opens the tab, then sends the prompt with its files", async () => {
    const app = withPeer();
    READABLE["/w/app/plan.md"] = "# Plan";
    const result = await nexus(app, [
      "chat",
      "new",
      "--device",
      "Mac mini",
      "--workspace",
      "site",
      "--prompt",
      "Read the plan",
      "--file",
      "plan.md",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("and sent it the prompt");
    expect(asked(app, "chat.new")[0]).not.toHaveProperty("prompt");
    expect(asked(app, "chat.send")[0]).toMatchObject({
      workspaceId: SITE,
      tabId: OPENED,
      text: "Read the plan",
      attachments: ["file-up-1"],
    });
  });

  test("worktree new makes the worktree, then sends the prompt with its files", async () => {
    const app = withPeer();
    READABLE["/w/app/plan.md"] = "# Plan";
    const result = await nexus(app, [
      "worktree",
      "new",
      "feature",
      "--device",
      "Mac mini",
      "--workspace",
      "site",
      "--prompt",
      "Read the plan",
      "--file",
      "plan.md",
    ]);
    expect(result.exitCode).toBe(0);
    expect(asked(app, "worktree.new")[0]).toMatchObject({ prompt: "" });
    expect(asked(app, "chat.send")[0]).toMatchObject({
      workspaceId: FIX,
      tabId: OPENED,
      text: "Read the plan",
      attachments: ["file-up-1"],
    });
  });
});

describe("--file and --image on this computer", () => {
  test("chat new opens the tab, then sends the prompt with its files and image", async () => {
    const app = withNewChat();
    READABLE["/w/app/plan.md"] = "# Plan";
    READABLE["/w/app/shot.gif"] = GIF;
    const result = await nexus(app, [
      "chat",
      "new",
      "--prompt",
      "Read the plan",
      "--file",
      "plan.md",
      "--image",
      "shot.gif",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("and sent it the prompt");
    expect(uiCalls(app, "chat.open")[0]).toMatchObject({ prompt: "" });
    expect(uiCalls(app, "chat.open")[0]).not.toHaveProperty("from");
    expect(uiCalls(app, "chat.send")[0]).toMatchObject({
      tabId: NEW_TAB,
      text: "Read the plan",
      files: [{ name: "plan.md", data: Buffer.from("# Plan").toString("base64") }],
      images: [{ mediaType: "image/gif" }],
    });
  });

  test("worktree new sends the files to its agent tab, and refuses them with --command", async () => {
    const app = withNewChat();
    READABLE["/w/app/plan.md"] = "# Plan";
    const result = await nexus(app, [
      "worktree",
      "new",
      "feature",
      "--prompt",
      "Go",
      "--file",
      "plan.md",
    ]);
    expect(result.exitCode).toBe(0);
    expect(uiCalls(app, "task.create")[0]).toMatchObject({ prompt: "" });
    expect(uiCalls(app, "chat.send")[0]).toMatchObject({ tabId: NEW_TAB, text: "Go" });
    const command = await nexus(app, [
      "worktree",
      "new",
      "other",
      "--command",
      "make",
      "--file",
      "plan.md",
    ]);
    expect(command.stderr).toContain("omit --command");
  });
});
