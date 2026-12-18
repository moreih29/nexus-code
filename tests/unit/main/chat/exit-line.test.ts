import { describe, expect, test } from "bun:test";
import { chatExitLine } from "../../../../src/main/features/chat/host-support";

describe("chatExitLine", () => {
  test("a clean exit is not abnormal", () => {
    expect(chatExitLine("ws:tab", { code: 0 }, 300)).toEqual({
      text: "a chat program exited (tab=ws:tab, code=0)",
      abnormal: false,
    });
  });

  test("a signal is named and the last size is added", () => {
    expect(chatExitLine("ws:tab", { code: null, signal: "SIGKILL" }, 493)).toEqual({
      text: "a chat program exited (tab=ws:tab, code=null, signal=SIGKILL, last seen holding 493 MB)",
      abnormal: true,
    });
  });

  test("a Windows exit code reads as signed and no signal is printed without one", () => {
    expect(chatExitLine("ws:tab", { code: 4294967295 }, undefined)).toEqual({
      text: "a chat program exited (tab=ws:tab, code=-1)",
      abnormal: true,
    });
  });
});
