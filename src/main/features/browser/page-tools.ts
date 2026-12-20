import type { WebContents } from "electron";
import { COMMANDS } from "../../../shared/keybindings/commands";

export const ZOOM_STEPS = [
  25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500,
] as const;

export type ZoomDirection = "in" | "out" | "reset";

export function nextZoomPercent(current: number, direction: ZoomDirection): number {
  if (direction === "reset") return 100;
  if (direction === "in") {
    return ZOOM_STEPS.find((step) => step > current + 0.5) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  }
  return [...ZOOM_STEPS].reverse().find((step) => step < current - 0.5) ?? ZOOM_STEPS[0];
}

export function zoomPercent(contents: Pick<WebContents, "getZoomFactor">): number {
  return Math.round(contents.getZoomFactor() * 100);
}

export function zoomPage(
  contents: Pick<WebContents, "getZoomFactor" | "setZoomFactor">,
  direction: ZoomDirection,
): number {
  const percent = nextZoomPercent(zoomPercent(contents), direction);
  contents.setZoomFactor(percent / 100);
  return percent;
}

export function zoomDirectionOf(command: string): ZoomDirection | null {
  if (command === COMMANDS.browserZoomIn) return "in";
  if (command === COMMANDS.browserZoomOut) return "out";
  if (command === COMMANDS.browserZoomReset) return "reset";
  return null;
}

export function findInPage(
  contents: Pick<WebContents, "findInPage" | "stopFindInPage">,
  text: string,
  forward: boolean,
  next: boolean,
): void {
  if (text === "") contents.stopFindInPage("clearSelection");
  else contents.findInPage(text, { forward, findNext: !next });
}

export function printPage(contents: Pick<WebContents, "print">): void {
  contents.print({ printBackground: true }, () => {});
}
