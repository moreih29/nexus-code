import { describe, expect, test } from "bun:test";
import {
  configKeysOf,
  configPlanOf,
  configUsageOf,
  configValues,
  defaultEffortOf,
  effortModelOf,
  parseConfigUsage,
  savedListedKeys,
  withListedKeys,
} from "../../../../../../src/renderer/services/chat/claude/config";
import { remoteAtStartup } from "../../../../../../src/renderer/services/chat/claude/settings-defaults";

const USAGE = [
  "Usage: /config key=value [key=value ...]",
  "  autoCompact=true|false",
  "  language=<value>",
  "  model=default|sonnet|opus|haiku|fable|best|sonnet[1m]|opus[1m]|fable[1m]|opusplan",
  "  remoteControl=true|false|default",
  "  someNewKey=a|b",
  "  theme=auto|dark|light",
].join("\n");

describe("configValues", () => {
  test("settings.json first, then the global config file, then the fallback", () => {
    const values = configValues(
      { autoCompactEnabled: false, permissions: { defaultMode: "plan" }, theme: "light" },
      { autoCompactEnabled: true, theme: "dark-ansi", respectGitignore: false, verbose: true },
    );
    expect(values.autoCompact).toBe(false);
    expect(values.permissionMode).toBe("plan");
    expect(values.theme).toBe("light");
    expect(values.gitignore).toBe(false);
    expect(values.verbose).toBe(true);
    expect(values.checkpoints).toBe(true);
    expect(values.worktreeBaseRef).toBe("fresh");
  });

  test("a key set nowhere without a known fallback is unknown", () => {
    const values = configValues({}, {});
    expect(values.workflows).toBeUndefined();
    expect(values.switchModelsOnFlag).toBeUndefined();
    expect(values.workflowSizeGuideline).toBeUndefined();
    expect(values.language).toBe("");
  });

  test("a value of the wrong type is not taken", () => {
    const values = configValues({ autoCompactEnabled: "no", outputStyle: 3 }, {});
    expect(values.autoCompact).toBe(true);
    expect(values.outputStyle).toBe("default");
  });
});

describe("configPlanOf", () => {
  test("one-word values go in one message, a value with a space alone", () => {
    expect(
      configPlanOf({ verbose: true, language: "Korean formal", editor: "vim" }).messages,
    ).toEqual(["/config editor=vim verbose=true", "/config language=Korean formal"]);
  });

  test("the permission mode, which /config no longer sets, is told apart from the messages", () => {
    expect(configPlanOf({ permissionMode: "bypassPermissions", model: "opus" })).toEqual({
      messages: ["/config model=opus"],
      model: "opus",
      permissionMode: "bypassPermissions",
    });
  });

  test("the language emptied goes back to its default; nothing changed sends nothing", () => {
    expect(configPlanOf({ language: "  " }).messages).toEqual(["/config language=default"]);
    expect(configPlanOf({})).toEqual({ messages: [] });
  });
});

describe("the keys /config lists", () => {
  test("parsed from the CLI's JSON answer: on/off, text and choices", () => {
    const listed = parseConfigUsage(configUsageOf(JSON.stringify({ result: USAGE })));
    expect(listed).toContainEqual({ key: "autoCompact", kind: "boolean" });
    expect(listed).toContainEqual({ key: "language", kind: "text" });
    expect(listed).toContainEqual({
      key: "remoteControl",
      kind: "choice",
      options: ["true", "false", "default"],
    });
    expect(listed.find((k) => k.key === "model")?.options).toContain("opus[1m]");
  });

  test("the dialog shows what the CLI lists: known keys as the table has them, new ones last", () => {
    const keys = configKeysOf(parseConfigUsage(USAGE));
    expect(keys.map((k) => k.key)).toEqual([
      "model",
      "autoCompact",
      "language",
      "permissionMode",
      "remoteControl",
      "theme",
      "someNewKey",
    ]);
    expect(keys.find((k) => k.key === "remoteControl")?.setting).toBe("remoteControlAtStartup");
    expect(keys.find((k) => k.key === "someNewKey")).toEqual({
      key: "someNewKey",
      group: "other",
      kind: "choice",
      options: ["a", "b"],
    });
    expect(configKeysOf(null).length).toBeGreaterThan(30);
  });

  test.each([
    ["2.1.0", false, false],
    ["2.1.108", false, true],
    ["2.1.298", false, true],
    ["2.1.299", true, true],
    ["", true, true],
  ])("Claude %s offers idle compaction %p and recap %p", (version, idle, recap) => {
    const fallback = configKeysOf(null, version).map((k) => k.key);
    const listed = configKeysOf(
      [
        { key: "idleCompaction", kind: "boolean" },
        { key: "recap", kind: "boolean" },
      ],
      version,
    ).map((k) => k.key);
    for (const keys of [fallback, listed]) {
      expect(keys.includes("idleCompaction")).toBe(idle);
      expect(keys.includes("recap")).toBe(recap);
    }
  });

  test("remote control at startup reads as on, off or the default", () => {
    const keys = configKeysOf(parseConfigUsage(USAGE));
    expect(configValues({ remoteControlAtStartup: true }, {}, keys).remoteControl).toBe("true");
    expect(configValues({}, { remoteControlAtStartup: false }, keys).remoteControl).toBe("false");
    expect(configValues({}, {}, keys).remoteControl).toBe("default");
    expect(configPlanOf({ remoteControl: "true", model: "opus" }, keys).messages).toEqual([
      "/config model=opus remoteControl=true",
    ]);
  });
});

describe("the permission modes offered", () => {
  const modes = (listed: Parameters<typeof configKeysOf>[0]) =>
    configKeysOf(listed).find((k) => k.key === "permissionMode")?.options;

  test("those its CLI lists and the one that asks nothing, which it leaves out", () => {
    expect(
      modes([{ key: "permissionMode", kind: "choice", options: ["default", "plan"] }]),
    ).toEqual(["default", "plan", "bypassPermissions"]);
  });

  test("the app's own where its CLI no longer lists the key", () => {
    expect(modes([{ key: "verbose", kind: "boolean" }])).toContain("bypassPermissions");
    expect(modes(null)).toContain("plan");
  });
});

describe("the keys kept between runs", () => {
  const keys = parseConfigUsage(USAGE);

  test("given back for the same workspace profile and version only", () => {
    const raw = withListedKeys(null, "ws\n", "2.1.321", keys);
    expect(savedListedKeys(raw, "ws\n", "2.1.321")).toEqual(keys);
    expect(savedListedKeys(raw, "ws\n", "2.1.322")).toBeNull();
    expect(savedListedKeys(raw, "ws\nwork", "2.1.321")).toBeNull();
    expect(savedListedKeys(raw, "ws\n", "")).toBeNull();
  });

  test("a new list takes its place's last, and leaves the others", () => {
    const first = withListedKeys(null, "a\n", "2.1.321", keys);
    const both = withListedKeys(first, "b\n", "2.1.321", keys.slice(0, 1));
    const next = withListedKeys(both, "a\n", "2.1.322", keys.slice(1));
    expect(savedListedKeys(next, "a\n", "2.1.322")).toEqual(keys.slice(1));
    expect(savedListedKeys(next, "a\n", "2.1.321")).toBeNull();
    expect(savedListedKeys(next, "b\n", "2.1.321")).toEqual(keys.slice(0, 1));
  });

  test("nothing from what is not such a list", () => {
    expect(savedListedKeys(null, "a", "1")).toBeNull();
    expect(savedListedKeys("not json", "a", "1")).toBeNull();
    expect(savedListedKeys("[]", "a", "1")).toBeNull();
    expect(savedListedKeys(JSON.stringify({ a: { version: "1", keys: [] } }), "a", "1")).toBeNull();
    expect(
      savedListedKeys(
        JSON.stringify({ a: { version: "1", keys: [{ key: "x", kind: "dial" }] } }),
        "a",
        "1",
      ),
    ).toBeNull();
    expect(withListedKeys("not json", "a", "1", keys)).toBe(
      JSON.stringify({ a: { version: "1", keys } }),
    );
  });
});

describe("the default effort", () => {
  const models = [
    { value: "opus", displayName: "Opus 5.5", resolvedModel: "claude-opus-5-5" },
    { value: "haiku", displayName: "Haiku 5.5", resolvedModel: "claude-haiku-5-5" },
  ];

  test("the model's own, else effortLevel", () => {
    const effective = {
      effortLevel: "high",
      modelSettings: { "claude-opus-5-5": { effortLevel: "xhigh" } },
    };
    expect(defaultEffortOf(effective, "claude-opus-5-5")).toBe("xhigh");
    expect(defaultEffortOf(effective, "claude-haiku-5-5")).toBe("high");
    expect(defaultEffortOf({}, "claude-haiku-5-5")).toBeUndefined();
  });

  test("of the new default model when the draft changes it, else the session's", () => {
    expect(effortModelOf("haiku", "claude-opus-5-5", models)?.id).toBe("claude-haiku-5-5");
    expect(effortModelOf("opus[1m]", "claude-haiku-5-5", models)?.id).toBe("claude-opus-5-5");
    expect(effortModelOf(undefined, "claude-opus-5-5", models)?.info?.displayName).toBe("Opus 5.5");
    const byDefault = {
      value: "default",
      displayName: "Default",
      resolvedModel: "claude-opus-5-5",
    };
    expect(
      effortModelOf(undefined, "claude-opus-5-5", [byDefault, ...models])?.info?.displayName,
    ).toBe("Opus 5.5");
  });
});

describe("remoteAtStartup", () => {
  test("on when the user set it and it can be; the gate can hold it back", () => {
    const init = { remote_control_available: true, remote_control_auto_enable: true };
    expect(remoteAtStartup(init)).toBe(true);
    expect(remoteAtStartup({ ...init, remote_control_auto_enable: false })).toBe(false);
    expect(remoteAtStartup({ ...init, remote_control_available: false })).toBe(false);
    expect(remoteAtStartup({ ...init, ide_rc_auto_enable_gate: false })).toBe(false);
  });
});
