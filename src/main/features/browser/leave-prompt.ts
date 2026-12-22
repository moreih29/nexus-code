import type { BaseWindow, WebContents } from "electron";
import { tryGetMainT } from "../../i18n";
import { answerLeave, leaveAsk, onLeaveAsk } from "./leave-guard";

const LEAVE = 0;
const STAY = 1;

export function askBeforeLeaving(contents: WebContents, window: () => BaseWindow | null): void {
  let open: AbortController | null = null;
  const stop = onLeaveAsk(contents, (ask) => {
    open?.abort();
    open = null;
    const host = ask ? window() : null;
    if (!ask || !host || host.isDestroyed()) return;
    const shown = new AbortController();
    open = shown;
    const t = tryGetMainT();
    const { dialog } = require("electron") as typeof import("electron");
    void dialog
      .showMessageBox(host, {
        type: "question",
        message: t?.("menu:page.leaveTitle") ?? "Leave this page?",
        detail: t?.("menu:page.leaveDetail") ?? "Changes you made may not be saved.",
        buttons: [t?.("menu:page.leave") ?? "Leave", t?.("menu:page.stay") ?? "Stay"],
        defaultId: LEAVE,
        cancelId: STAY,
        signal: shown.signal,
      })
      .then(({ response }) => {
        if (shown.signal.aborted || contents.isDestroyed() || leaveAsk(contents) !== ask) return;
        answerLeave(contents, response === LEAVE);
      });
  });
  contents.once("destroyed", () => {
    stop();
    open?.abort();
  });
}
