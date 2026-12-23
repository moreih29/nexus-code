import { describe, expect, test } from "bun:test";
import {
  historyModel,
  modelBefore,
  uuidBefore,
} from "../../../../../../src/renderer/services/chat/claude/history";
import { applyLines } from "../../../../../../src/renderer/services/chat/claude/stream-model";
import { type ChatModel, emptyModel } from "../../../../../../src/renderer/services/chat/model";
import { withRelayed } from "../../../../../../src/renderer/services/chat/relayed";
import { type RelaySender, relayHeader } from "../../../../../../src/shared/chat/relay";

const FROM: RelaySender = { kind: "tab", agent: "claude", name: "Plan", tabId: "plan" };
const HEADER = relayHeader(FROM);
const text = (value: string) => ({ type: "text", text: value });
const IMAGE = { type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } };

const BEFORE = [
  { type: "user", uuid: "u0", message: { role: "user", content: "start" } },
  { type: "assistant", uuid: "a0", message: { id: "m0", content: [text("started")] } },
];
const merged = (content: unknown[], mergedSendUuids?: string[]) => ({
  type: "user",
  uuid: "u3",
  message: { role: "user", content },
  ...(mergedSendUuids ? { mergedSendUuids } : {}),
});
const THREE = [text("mine\n"), text(`${HEADER}\n\ntheirs\n`), IMAGE, text("mine too")];

function shown(model: ChatModel): string[] {
  return withRelayed(model.items, undefined).flatMap((item) =>
    item.kind === "user" || item.kind === "received" ? [`${item.kind}:${item.text}`] : [],
  );
}

describe("messages Claude Code joined into one", () => {
  test("read back as the messages they were, each by who sent it", () => {
    for (const uuids of [["u1", "u2"], undefined]) {
      const model = historyModel([...BEFORE, merged(THREE, uuids)]);
      expect(shown(model)).toEqual(["user:start", "user:mine", "received:theirs", "user:mine too"]);
      expect(new Set(model.items.map((item) => item.key)).size).toBe(model.items.length);
      expect(model.items.at(-1)).toMatchObject({ uuid: "u3", images: [{ data: "AA" }] });
    }
  });

  test("an agent's first message does not take the user's after it", () => {
    const model = historyModel([merged([text(`${HEADER}\n\ntheirs\n`), text("mine")], ["u1"])]);
    expect(shown(model)).toEqual(["received:theirs", "user:mine"]);
  });

  test("one text is told apart by the queue Claude Code kept, or by the lines agents start with", () => {
    const theirs = `${HEADER}\n\ntheirs`;
    const joined = {
      type: "user",
      uuid: "u3",
      message: { role: "user", content: `mine\n${theirs}\nmine too` },
      mergedSendUuids: ["u1", "u2"],
    };
    const queue = ["mine", theirs, "mine too"].map((content) => ({
      type: "queue-operation",
      operation: "enqueue",
      content,
    }));
    expect(shown(historyModel([...queue, joined]))).toEqual([
      "user:mine",
      "received:theirs",
      "user:mine too",
    ]);
    expect(shown(historyModel([joined]))).toEqual(["user:mine", "received:theirs\nmine too"]);
    const quoted = { ...joined, mergedSendUuids: undefined };
    expect(shown(historyModel([quoted]))).toHaveLength(1);
  });

  test("the user's own are told apart only by the ids Claude Code kept", () => {
    const own = [text("one\n"), text("two")];
    expect(shown(historyModel([merged(own, ["u1"])]))).toEqual(["user:one", "user:two"]);
    expect(shown(historyModel([merged(own)]))).toEqual(["user:one\n\ntwo"]);
  });

  test("going back to any of them goes back to before them all", () => {
    const model = historyModel([...BEFORE, merged(THREE, ["u1", "u2"])]);
    for (const uuid of ["u1", "u2", "u3"]) {
      expect(uuidBefore(model, uuid)).toBe("a0");
      expect(modelBefore(model, uuid).items).toHaveLength(2);
    }
  });

  test("live, each keeps its words and they go back as one", () => {
    const send = (seq: number, uuid: string, content: unknown) => ({
      seq,
      dir: "in" as const,
      message: { type: "user", uuid, message: { role: "user", content } },
    });
    const took = (seq: number, uuid: string, content: unknown) => ({
      seq,
      dir: "out" as const,
      message: { type: "user", uuid, isReplay: true, message: { role: "user", content } },
    });
    const theirs = `${HEADER}\n\ntheirs`;
    const sends = [send(1, "u1", "mine"), send(2, "u2", theirs), send(3, "u3", "mine too")];
    const blocks = [text("mine\n"), text(`${theirs}\n`), text("mine too")];
    for (const joined of [blocks, `mine\n${theirs}\nmine too`]) {
      for (const before of [sends, []]) {
        const model = applyLines(emptyModel(), [
          ...before,
          took(4, "u1", "mine"),
          took(5, "u2", theirs),
          took(6, "u3", joined),
        ]);
        expect(shown(model)).toEqual(["user:mine", "received:theirs", "user:mine too"]);
        expect(modelBefore(model, "u3").items).toEqual([]);
      }
    }
  });
});

test("a command an agent sent reads back as that agent's", () => {
  const command = "<command-name>/goal</command-name>\n<command-args>Pass</command-args>";
  const model = historyModel([merged([text(`${HEADER}\n`), text(command)])]);
  expect(shown(model)).toEqual(["received:/goal Pass"]);
});
