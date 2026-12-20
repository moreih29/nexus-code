import type { WebContents } from "electron";

const ONE_PIXEL = { x: 0, y: 0, width: 1, height: 1 };
const PRESENTED_AFTER_MS = 200;
const NEW_PAGE_EVENTS = ["did-navigate", "dom-ready", "did-finish-load"] as const;

export function drawEachPageUnseen(
  contents: WebContents,
  unseen: () => boolean,
  surface: () => void,
  surfaceAt: "did-navigate" | "dom-ready",
): void {
  let surfaced = false;
  const draw = () => {
    if (contents.isDestroyed() || !unseen()) return;
    contents.capturePage(ONE_PIXEL, { stayHidden: true }).catch(() => {});
  };
  for (const event of NEW_PAGE_EVENTS) {
    contents.on(event as "dom-ready", () => {
      draw();
      setTimeout(draw, PRESENTED_AFTER_MS);
    });
  }
  contents.on(surfaceAt as "dom-ready", () => {
    if (surfaced || contents.isDestroyed() || !unseen()) return;
    surfaced = true;
    surface();
    draw();
  });
}
