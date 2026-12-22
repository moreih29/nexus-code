import type { WebContents, WebFrameMain } from "electron";
import { ALLOW_CLIPBOARD, REFUSE_CLIPBOARD } from "./clipboard-scripts";

function runIn(frame: WebFrameMain | null | undefined, script: string): void {
  if (!frame || frame.isDestroyed()) return;
  frame.executeJavaScript(script).catch(() => {});
}

function runInAll(contents: WebContents, script: string): void {
  for (const frame of contents.mainFrame.framesInSubtree) runIn(frame, script);
}

export function keepFromClipboard(contents: WebContents, whileHeadless: () => boolean): void {
  contents.on("frame-created", (_event, { frame }) => {
    if (whileHeadless()) runIn(frame, REFUSE_CLIPBOARD);
  });
  contents.on("did-frame-navigate", () => {
    if (whileHeadless()) runInAll(contents, REFUSE_CLIPBOARD);
  });
  runInAll(contents, REFUSE_CLIPBOARD);
}

export function allowClipboard(contents: WebContents): void {
  runInAll(contents, ALLOW_CLIPBOARD);
}
