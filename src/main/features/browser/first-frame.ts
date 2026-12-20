import type { WebContentsView } from "electron";

const ONE_PIXEL = { x: 0, y: 0, width: 1, height: 1 };
const NEW_PAGE_EVENTS = ["did-navigate", "dom-ready", "did-finish-load"] as const;

export function drawEachPageUnseen(view: WebContentsView, unseen: () => boolean): void {
  const contents = view.webContents;
  let surfaced = false;
  const draw = () => {
    if (contents.isDestroyed() || !unseen()) return;
    contents.capturePage(ONE_PIXEL, { stayHidden: true }).catch(() => {});
  };
  for (const event of NEW_PAGE_EVENTS) contents.on(event as "dom-ready", draw);
  contents.on("dom-ready", () => {
    if (surfaced || contents.isDestroyed() || !unseen()) return;
    surfaced = true;
    const bounds = view.getBounds();
    view.setBounds({ ...bounds, width: bounds.width - 1 });
    view.setBounds(bounds);
    draw();
  });
}
