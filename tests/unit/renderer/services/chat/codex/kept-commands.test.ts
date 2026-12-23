import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as ipc from "../../../../../../src/renderer/ipc/client";
import {
  applyCodexLines,
  type CodexModel,
  emptyCodexModel,
} from "../../../../../../src/renderer/services/chat/codex/model";
import {
  typedCommandsOf,
  withKeptCommands,
} from "../../../../../../src/renderer/services/chat/codex/model-typed";
import type { ChatLine } from "../../../../../../src/renderer/services/chat/model";
import { withRelayed } from "../../../../../../src/renderer/services/chat/relayed";
import { useCodexCommandsStore } from "../../../../../../src/renderer/state/stores/codex-commands";
import type { CodexCommand } from "../../../../../../src/shared/types/app-state";

const T = "t1";
let seq = 0;
const line = (dir: "in" | "out", message: unknown, at: number): ChatLine => ({
  seq: ++seq,
  dir,
  message,
  at,
});
const turn = (id: string, startedAt: number) => ({
  id,
  status: "completed",
  startedAt,
  items: [
    { type: "userMessage", id: `${id}-u`, content: [{ type: "text", text: id }] },
    { type: "agentMessage", id: `${id}-a`, text: `${id}!` },
  ],
});
const page = (
  turns: object[],
  nextCursor: string | null,
  cursor?: string,
  from: CodexModel = applyCodexLines(emptyCodexModel(), [
    line("in", { id: 1, method: "thread/resume", params: { threadId: T } }, 1),
    line("out", { id: 1, result: { thread: { id: T } } }, 1),
  ]),
) => {
  const params = { threadId: T, sortDirection: "desc", itemsView: "full", cursor };
  return applyCodexLines(from, [
    line("in", { id: 2, method: "thread/turns/list", params }, 1),
    line("out", { id: 2, result: { data: turns, nextCursor } }, 1),
  ]);
};
const command = (text: string, at: number, afterTurnId?: string): CodexCommand => ({
  threadId: T,
  at,
  text,
  ...(afterTurnId ? { afterTurnId } : {}),
});
const said = (m: CodexModel) =>
  m.items.flatMap((item) => (item.kind === "user" ? [item.text] : []));

let saved: ReturnType<typeof spyOn>;
beforeEach(() => {
  saved = spyOn(ipc, "ipcCallResult").mockResolvedValue({ ok: true, value: undefined });
});
afterEach(() => {
  saved.mockRestore();

  useCodexCommandsStore.setState({ commands: [] });
});

test("commands come back between the turns they were typed between", () => {
  const model = withKeptCommands(page([turn("b", 20), turn("a", 10)], null), [
    command("/goal x", 15_000, "a"),
    command("/goal clear", 16_000, "a"),
    command("/compact", 30_000, "b"),
    { ...command("/goal other", 15_000, "a"), threadId: "t2" },
  ]);
  expect(said(model)).toEqual(["a", "/goal x", "/goal clear", "b", "/compact"]);
  expect(new Set(model.items.map((item) => item.key)).size).toBe(model.items.length);
});

test("a goal that opened the conversation goes before its turn, though both began in one second", () => {
  const model = withKeptCommands(page([turn("a", 10)], null), [command("/goal x", 10_400)]);
  expect(said(model)).toEqual(["/goal x", "a"]);
});

test("a command from an earlier page waits for that page", () => {
  const commands = [command("/goal x", 9_000), command("/compact", 15_000, "a")];
  const newest = withKeptCommands(page([turn("b", 20)], "more"), commands);
  expect(said(newest)).toEqual(["b"]);
  const all = withKeptCommands(page([turn("a", 10)], null, "more", newest), commands);
  expect(said(all)).toEqual(["/goal x", "a", "/compact", "b"]);
  expect(withKeptCommands(all, commands)).toBe(all);
});

test("a command whose turn Codex no longer has goes by its time", () => {
  const model = withKeptCommands(page([turn("b", 20), turn("a", 10)], null), [
    command("/compact", 15_000, "gone"),
  ]);
  expect(said(model)).toEqual(["a", "/compact", "b"]);
});

test("an agent's command comes back as that agent's", () => {
  const model = withKeptCommands(page([turn("a", 10)], null), [
    {
      ...command("/goal x", 15_000, "a"),
      from: { kind: "tab", agent: "claude", name: "Plan", workspaceId: "w", tabId: "p" },
    },
  ]);
  expect(withRelayed(model.items, undefined).at(-1)).toMatchObject({
    kind: "received",
    text: "/goal x",
    from: { kind: "tab", agent: "claude", name: "Plan" },
  });
});

test("a typed command is noted with its turn, and reading the log again shows it once", () => {
  const before = page([turn("a", 10)], null);
  const typed = line(
    "in",
    { id: 3, method: "thread/goal/set", params: { threadId: T, objective: "x" } },
    15_000,
  );
  const live = applyCodexLines(before, [typed]);
  const commands = typedCommandsOf(live, () => true);
  expect(commands).toEqual([command("/goal x", 15_000, "a")]);
  expect(said(withKeptCommands(live, commands))).toEqual(["a", "/goal x"]);
  const again = applyCodexLines(withKeptCommands(before, commands), [typed]);
  expect(said(again)).toEqual(["a", "/goal x"]);
});

test("the store keeps the sender, copies to a fork and forgets a deleted conversation", () => {
  const store = useCodexCommandsStore.getState();
  store.add([command("/goal x", 5), command("/compact", 9, "a")]);
  store.setSender(T, 9, { kind: "tab", agent: "claude", name: "Plan", waits: true });
  store.copy(T, "fork", ({ afterTurnId }) => !afterTurnId);
  expect(useCodexCommandsStore.getState().commands).toEqual([
    command("/goal x", 5),
    { ...command("/compact", 9, "a"), from: { kind: "tab", agent: "claude", name: "Plan" } },
    { ...command("/goal x", 5), threadId: "fork" },
  ]);
  store.forget(T);
  expect(useCodexCommandsStore.getState().commands).toEqual([
    { ...command("/goal x", 5), threadId: "fork" },
  ]);
  expect(saved.mock.calls.at(-1)).toEqual([
    "appState",
    "set",
    { codexCommands: [{ ...command("/goal x", 5), threadId: "fork" }] },
  ]);
});
