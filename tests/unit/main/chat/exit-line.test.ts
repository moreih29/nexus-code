import { describe, expect, test } from "bun:test";
import { chatExitLine } from "../../../../src/main/features/chat/host-support";

describe("chatExitLine", () => {
  test("a clean exit is not abnormal", () => {
    expect(chatExitLine("ws:tab", { code: 0 }, 300)).toEqual({
      text: "a chat program exited (tab=ws:tab, code=0)",
      abnormal: false,
      exit: "0",
    });
  });

  test("a signal is named and the last size is added", () => {
    expect(chatExitLine("ws:tab", { code: null, signal: "SIGKILL" }, 493)).toEqual({
      text: "a chat program exited (tab=ws:tab, code=null, signal=SIGKILL, last seen holding 493 MB)",
      abnormal: true,
      exit: "SIGKILL",
    });
  });

  test("a Windows exit code reads as signed and no signal is printed without one", () => {
    expect(chatExitLine("ws:tab", { code: 4294967295 }, undefined)).toEqual({
      text: "a chat program exited (tab=ws:tab, code=-1)",
      abnormal: true,
      exit: "-1",
    });
  });

  test.each([143, 1])("a program the app stopped is not abnormal, code %d", (code) => {
    expect(chatExitLine("ws:tab", { code, stopped: true }, 300)).toEqual({
      text: `a chat program was stopped (tab=ws:tab, code=${code})`,
      abnormal: false,
      exit: String(code),
    });
  });
});
