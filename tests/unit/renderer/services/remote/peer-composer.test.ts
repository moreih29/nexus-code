import { describe, expect, test } from "bun:test";
import type { ChatCommand, ChatSettings } from "../../../../../packages/remote-protocol/src";
import { emptyModel } from "../../../../../src/renderer/services/chat/model";
import {
  mentionOf,
  peerComposerController,
} from "../../../../../src/renderer/services/remote/peer-composer-controller";
import {
  commandInfosOf,
  commandOf,
  heldQueueOf,
  helpText,
  modelsOf,
  withSettings,
} from "../../../../../src/renderer/services/remote/peer-composer-parts";

const ref = { deviceId: "d1", workspaceId: "w1", tabId: "t1" };

const settings: ChatSettings = {
  agent: "claude",
  model: "opus",
  effort: "high",
  permissionMode: "default",
  options: {
    models: [
      { id: "default", label: "Default" },
      { id: "opus", label: "Opus" },
    ],
    efforts: ["low", "high"],
    modes: [{ id: "default", label: "Ask before edits" }],
  },
};

function png(): string {
  const b = Buffer.alloc(32, 1);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(2, 16);
  b.writeUInt32BE(2, 20);
  return b.toString("base64");
}

function recording(fail?: string) {
  const calls: { method: string; args: Record<string, unknown> }[] = [];
  const call = (async (_channel: string, method: string, args: Record<string, unknown>) => {
    calls.push({ method, args });
    if (fail === method) return { ok: false, kind: "unavailable", message: "not now" };
    if (method === "peerChatAttach")
      return { ok: true, value: { attachmentId: `a${calls.length}` } };
    if (method === "peerChatConfigure") return { ok: true, value: { ...settings, ...args } };
    return { ok: true, value: {} };
  }) as never;
  return { calls, call };
}

function controller(call: never, now: ChatSettings | null = settings) {
  const told: ChatSettings[] = [];
  const made = peerComposerController({
    ref,
    agent: "claude",
    settings: () => now,
    onSettings: (s) => told.push(s),
    filesRefused: "images only",
    call,
  });
  return { made, told };
}

describe("the composer of another computer's chat", () => {
  test("sends a message there, its images given ahead", async () => {
    const { calls, call } = recording();
    const { made } = controller(call);
    await made.send("look", [{ mediaType: "image/png", data: png() }]);
    expect(calls.map((c) => c.method)).toEqual(["peerChatAttach", "peerChatSend"]);
    expect(calls[0]?.args).toMatchObject({ ...ref, mediaType: "image/png", data: png() });
    expect(calls[1]?.args).toEqual({ ...ref, text: "look", attachments: ["a1"] });
  });

  test("before its device says what it lets do: ⌘⇧↩ is held there, ⌘↩ goes as ↩ does", async () => {
    const { calls, call } = recording();
    const { made } = controller(call);
    made.enqueue("next", []);
    await Promise.resolve();
    await made.sendNow?.("now");
    await made.readHeldNow?.();
    expect(calls).toEqual([
      { method: "peerChatSend", args: { ...ref, text: "next", when: "after" } },
      { method: "peerChatSend", args: { ...ref, text: "now" } },
    ]);
    expect(made.supports("cancel_async_message")).toBe(false);
  });

  test("a held message whose answer was lost comes back from what was shown", async () => {
    const errors: string[] = [];
    const taking = (kind: string) =>
      peerComposerController({
        ref: { deviceId: "d1", workspaceId: "w1", tabId: "t1" },
        agent: "claude",
        settings: () => settings,
        onSettings: () => {},
        filesRefused: "images only",
        onError: (message) => void errors.push(message),
        held: () => [{ id: "q1", text: "a long message" }],
        call: (async () => ({ ok: false, kind, message: "no answer in time" })) as never,
      }).takeBackQueued?.("q1");
    expect(await taking("send-unconfirmed")).toEqual({
      id: "q1",
      text: "a long message",
      images: [],
    });
    expect(errors).toEqual(["no answer in time"]);
    await expect(taking("send-rejected")).rejects.toThrow("no answer in time");
  });

  test("a message goes when its keys say, held there, taken back whole", async () => {
    const calls: { method: string; args: Record<string, unknown> }[] = [];
    const call = (async (_channel: string, method: string, args: Record<string, unknown>) => {
      calls.push({ method, args });
      if (method === "peerChatUnqueue") return { ok: true, value: { text: "the whole text" } };
      if (method === "peerChatWithdraw") return { ok: true, value: { withdrawn: true } };
      if (method === "peerChatImage") {
        const index = (args.ref as { index: number }).index;
        return index === 0
          ? { ok: true, value: { mediaType: "image/png", data: "AAAA", width: 1, height: 1 } }
          : { ok: false, kind: "invalid", message: "no such image" };
      }
      return { ok: true, value: {} };
    }) as never;
    const made = peerComposerController({
      ref,
      agent: "claude",
      settings: () => settings,
      onSettings: () => {},
      filesRefused: "images only",
      can: () => ({
        rewind: true,
        fork: true,
        background: true,
        now: true,
        withdraw: true,
        hurry: true,
      }),
      held: () => [{ id: "q1", text: "the whole", truncated: true, images: 2 }],
      call,
    });
    made.enqueue("later", []);
    await Promise.resolve();
    await made.sendNow?.("now");
    await made.readHeldNow?.();
    expect(await made.withdraw?.("u3")).toBe(true);
    expect(await made.takeBackQueued?.("q1")).toEqual({
      id: "q1",
      text: "the whole text",
      images: [{ mediaType: "image/png", data: "AAAA" }],
    });
    expect(made.removeQueued("q2")).toBeUndefined();
    expect(made.supports("cancel_async_message")).toBe(true);
    expect(calls).toEqual([
      { method: "peerChatSend", args: { ...ref, text: "later", when: "after" } },
      { method: "peerChatSend", args: { ...ref, text: "now", when: "now" } },
      { method: "peerChatHurry", args: ref },
      { method: "peerChatWithdraw", args: { ...ref, itemKey: "u3" } },
      { method: "peerChatImage", args: { ...ref, ref: { kind: "held", id: "q1", index: 0 } } },
      { method: "peerChatImage", args: { ...ref, ref: { kind: "held", id: "q1", index: 1 } } },
      { method: "peerChatUnqueue", args: { ...ref, id: "q1" } },
      { method: "peerChatUnqueue", args: { ...ref, id: "q2" } },
    ]);
  });

  test("a Codex peer composer passes the three send timings to the host", async () => {
    const { calls, call } = recording();
    const made = peerComposerController({
      ref,
      agent: "codex",
      settings: () => settings,
      onSettings: () => {},
      filesRefused: "images only",
      can: () => ({ now: true }),
      call,
    });
    await made.send("next");
    await made.sendNow?.("now");
    made.enqueue("later");
    await Promise.resolve();
    expect(calls).toEqual([
      { method: "peerChatSend", args: { ...ref, text: "next" } },
      { method: "peerChatSend", args: { ...ref, text: "now", when: "now" } },
      { method: "peerChatSend", args: { ...ref, text: "later", when: "after" } },
    ]);
    expect(made.withdraw).toBeUndefined();
    expect(made.readHeldNow).toBeUndefined();
  });

  test("the held messages above the box: one cut short ends in an ellipsis, its images there", () => {
    const there = (index: number) => ({
      mediaType: "",
      data: "",
      remote: { kind: "held", id: "q2", index },
    });
    expect(
      heldQueueOf([
        { id: "q1", text: "short" },
        { id: "q2", text: "long", truncated: true, images: 2 },
      ]),
    ).toEqual([
      { id: "q1", text: "short", images: [] },
      { id: "q2", text: "long…", images: [there(0), there(1)] },
    ]);
    expect(heldQueueOf(undefined)).toEqual([]);
  });

  test("a refusal there is an error the composer tells", async () => {
    const { call } = recording("peerChatSend");
    await expect(controller(call).made.send("hi")).rejects.toThrow("not now");
    await expect(controller(recording().call).made.attach("a.pdf", "")).rejects.toThrow(
      "images only",
    );
  });

  test("a message sent during a turn that did not go is told, the box being empty already", async () => {
    const { call } = recording("peerChatSend");
    const errors: string[] = [];
    const made = peerComposerController({
      ref,
      agent: "claude",
      settings: () => settings,
      onSettings: () => {},
      filesRefused: "images only",
      onError: (message) => errors.push(message),
      call,
    });
    made.enqueue("next", []);
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toEqual(["not now"]);
  });

  test("a chip a bare command opened is dropped here, as the store drops a local chat's", () => {
    const opened: number[] = [];
    const made = peerComposerController({
      ref,
      agent: "claude",
      settings: () => settings,
      onSettings: () => {},
      filesRefused: "images only",
      onRevealed: (seq) => opened.push(seq),
      call: recording().call,
    });
    made.revealed?.(3);
    expect(opened).toEqual([3]);
  });

  test("its chips set what the chat runs with there, and hear what it runs with after", async () => {
    const { calls, call } = recording();
    const { made, told } = controller(call);
    await made.setModel("default");
    await made.setEffort("low");
    await made.setPermissionMode("plan");
    expect(calls.map((c) => c.args)).toEqual([
      { ...ref, model: "default" },
      { ...ref, effort: "low" },
      { ...ref, permissionMode: "plan" },
    ]);
    expect(told.map((s) => [s.model, s.effort, s.permissionMode])).toEqual([
      ["default", "high", "default"],
      ["opus", "low", "default"],
      ["opus", "high", "plan"],
    ]);
  });

  test("offers effort only for a model that takes it, and nothing only a chat here has", () => {
    const { call } = recording();
    expect(controller(call).made.supports("apply_flag_settings")).toBe(true);
    const none = { ...settings, options: { ...settings.options, efforts: [] } };
    expect(controller(call, none).made.supports("apply_flag_settings")).toBe(false);
    expect(controller(call, null).made.supports("apply_flag_settings")).toBe(false);
    expect(controller(call).made.supports("cancel_async_message")).toBe(false);
  });

  test("a file other than an image goes ahead in pieces, and its message carries it", async () => {
    const calls: { method: string; args: Record<string, unknown> }[] = [];
    const call = (async (_channel: string, method: string, args: Record<string, unknown>) => {
      calls.push({ method, args });
      if (method === "peerChatUploadBegin") return { ok: true, value: { uploadId: "u1" } };
      if (method === "peerChatUploadEnd") return { ok: true, value: { attachmentId: "f1" } };
      if (method === "peerChatAttach") return { ok: true, value: { attachmentId: "i1" } };
      return { ok: true, value: {} };
    }) as never;
    const { made } = controller(call);
    expect(made.maxAttachments).toBe(4);
    const big = new File([new Uint8Array(512 * 1024 + 3).fill(7)], "data.bin", {
      type: "application/octet-stream",
    });
    expect(await made.upload?.(big)).toBe("f1");
    expect(calls.map((c) => c.method)).toEqual([
      "peerChatUploadBegin",
      "peerChatUploadChunk",
      "peerChatUploadChunk",
      "peerChatUploadEnd",
    ]);
    expect(calls[0]?.args).toEqual({
      ...ref,
      name: "data.bin",
      size: 512 * 1024 + 3,
      mediaType: "application/octet-stream",
    });
    expect(calls.slice(1, 3).map((c) => c.args.offset)).toEqual([0, 512 * 1024]);
    expect(calls[2]?.args).toMatchObject({ deviceId: "d1", uploadId: "u1" });
    expect(Buffer.from(String(calls[2]?.args.data), "base64")).toEqual(Buffer.from([7, 7, 7]));
    calls.length = 0;
    await made.sendUploaded?.("queue", "see", [{ mediaType: "image/png", data: png() }], ["f1"]);
    expect(calls.at(-1)).toEqual({
      method: "peerChatSend",
      args: { ...ref, text: "see", attachments: ["i1", "f1"], when: "after" },
    });
  });

  test("a device before 0.10.0 takes images only, and says so", async () => {
    const call = (async (_channel: string, method: string) =>
      method === "peerChatUploadBegin"
        ? { ok: false, kind: "unsupported", message: "no method" }
        : { ok: true, value: {} }) as never;
    const file = new File(["hi"], "a.txt", { type: "text/plain" });
    await expect(controller(call).made.upload?.(file) ?? Promise.resolve()).rejects.toThrow(
      "images only",
    );
  });

  test("an @ lists what the chat's agent suggests there", async () => {
    const calls: { method: string; args: Record<string, unknown> }[] = [];
    const call = (async (_channel: string, method: string, args: Record<string, unknown>) => {
      calls.push({ method, args });
      return { ok: true, value: { paths: ["src/", "src/app.ts"] } };
    }) as never;
    const { made } = controller(call);
    expect(made.supports("file_suggestions")).toBe(true);
    expect(await made.fileSuggestions("app")).toEqual(["src/", "src/app.ts"]);
    expect(await made.fileSuggestions("")).toEqual(["src/", "src/app.ts"]);
    expect(calls).toEqual([
      { method: "peerChatFileSuggestions", args: { ...ref, query: "app" } },
      { method: "peerChatFileSuggestions", args: { ...ref, query: "" } },
    ]);
  });

  test("from a device before 0.13.0, the workspace's files by name, from the chat's folder", async () => {
    const calls: string[] = [];
    const call = (async (_channel: string, method: string, args: Record<string, unknown>) => {
      calls.push(method);
      if (method === "peerChatFileSuggestions")
        return { ok: false, kind: "unsupported", message: "no method" };
      expect(args).toEqual({ deviceId: "d1", workspaceId: "w1", query: "app", limit: 50 });
      return { ok: true, value: { files: ["pkg/src/app.ts", "docs/app.md"] } };
    }) as never;
    const made = peerComposerController({
      ref,
      agent: "claude",
      settings: () => settings,
      onSettings: () => {},
      filesRefused: "images only",
      folders: () => ({ root: "/home/me/repo", cwd: "/home/me/repo/pkg" }),
      call,
    });
    expect(await made.fileSuggestions("app")).toEqual(["src/app.ts", "/home/me/repo/docs/app.md"]);
    expect(await made.fileSuggestions("app")).toHaveLength(2);
    expect(await made.fileSuggestions(" ")).toEqual([]);
    expect(calls).toEqual(["peerChatFileSuggestions", "peerFilesFind", "peerFilesFind"]);
  });

  test("a refused @ lists nothing", async () => {
    const { call } = recording("peerChatFileSuggestions");
    expect(await controller(call).made.fileSuggestions("app")).toEqual([]);
  });

  test("its model chip lists the chat's models, the one it runs knowing its efforts", () => {
    expect(modelsOf(settings)).toEqual([
      { value: "default", displayName: "Default" },
      { value: "opus", displayName: "Opus", supportedEffortLevels: ["low", "high"] },
    ]);
    const model = withSettings({ ...emptyModel(), model: "claude-opus-5-5" }, settings);
    expect(model).toMatchObject({
      model: "opus",
      chosenModel: "opus",
      effort: "high",
      permissionMode: "default",
    });
    expect(model.init?.models).toHaveLength(2);
    const before = emptyModel();
    expect(withSettings(before, null)).toBe(before);
  });

  test("a typed command runs there, sets a chip, or goes as a message", () => {
    const commands: ChatCommand[] = [
      { name: "rename", description: "Rename", runs: "command", args: "<title>" },
      { name: "model", description: "Model", runs: "settings", sets: "model" },
      { name: "review", description: "Review", runs: "send" },
    ];
    expect(commandOf(commands, "/rename  Notes ")).toEqual({
      kind: "command",
      name: "rename",
      args: "Notes",
    });
    expect(commandOf(commands, "/model opus")).toEqual({
      kind: "set",
      sets: "model",
      value: "opus",
    });
    expect(commandOf(commands, "/model")).toEqual({ kind: "set", sets: "model" });
    expect(commandOf(commands, "/review")).toBeNull();
    expect(commandOf(commands, "/unknown")).toBeNull();
    expect(commandOf(commands, "hello")).toBeNull();
    expect(commandInfosOf(commands)[0]).toEqual({
      name: "rename",
      description: "Rename",
      argumentHint: "<title>",
    });
  });
});

describe("a typed command of another computer's chat", () => {
  const commands: ChatCommand[] = [
    { name: "background", description: "Bg", runs: "command", aliases: ["bg"] },
    { name: "review", description: "Review", runs: "send" },
  ];
  test("Codex commands typed before discovery still take the command or settings route", () => {
    expect(commandOf([], "/COMPACT", "codex")).toEqual({ kind: "command", name: "compact" });
    expect(commandOf([], "/clear", "codex")).toEqual({ kind: "command", name: "new" });
    expect(commandOf([], "/effort high", "codex")).toEqual({
      kind: "set",
      sets: "effort",
      value: "high",
    });
    expect(commandOf([], "/compact", "claude")).toBeNull();
    expect(commandOf([], "explain /compact", "codex")).toBeNull();
  });

  test("runs by its alias as by its name", () => {
    expect(commandOf(commands, "/bg now")).toEqual({
      kind: "command",
      name: "background",
      args: "now",
    });
    expect(commandOf(commands, "/review")).toBeNull();
  });

  test("/help lists the app's commands it runs, there and here", () => {
    const text = helpText("claude", commands, ["copy"]);
    expect(text).toContain("- `/background` — Bg");
    expect(text).toContain("- `/copy` — ");
    expect(text).not.toContain("/review");
  });
});

describe("an @ from a device before 0.13.0", () => {
  const unix = { root: "/home/me/repo", cwd: "/home/me/repo" };
  test("names a file of the chat's folder as the workspace's search found it", () => {
    expect(mentionOf("src/app.ts", unix)).toBe("src/app.ts");
    expect(mentionOf("src/app.ts", { root: "/home/me/repo/", cwd: "/home/me/repo" })).toBe(
      "src/app.ts",
    );
  });

  test("from a chat in a folder under the workspace's, relative to it, and absolute outside it", () => {
    const sub = { root: "/home/me/repo", cwd: "/home/me/repo/pkg" };
    expect(mentionOf("pkg/a.ts", sub)).toBe("a.ts");
    expect(mentionOf("other/a.ts", sub)).toBe("/home/me/repo/other/a.ts");
    expect(mentionOf("a.ts", { root: "/home/me/repo", cwd: "/home/me/repo2" })).toBe(
      "/home/me/repo/a.ts",
    );
  });

  test("on Windows, with its separators and its case", () => {
    const win = { root: "C:\\Users\\me\\repo", cwd: "c:\\users\\me\\repo\\pkg" };
    expect(mentionOf("pkg/src/a.ts", win)).toBe("src/a.ts");
    expect(mentionOf("docs/a.md", win)).toBe("C:\\Users\\me\\repo\\docs\\a.md");
  });
});
