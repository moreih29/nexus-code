import type { Session, WebContents } from "electron";
import type { RecordingPages } from "../../../../../src/main/features/browser/recordings";

export interface FakeRecordingPages extends RecordingPages {
  readonly held: string[];
  readonly released: string[];
  readonly handlers: number;
  shown: boolean;
  closeTab(): void;
}

export function fakeRecordingPages(): FakeRecordingPages {
  let destroyed: (() => void) | null = null;
  let handlers = 0;
  const session = {
    setDisplayMediaRequestHandler: () => {
      handlers++;
    },
  } as unknown as Session;
  const contents = {
    isDestroyed: () => false,
    mainFrame: { isDestroyed: () => false },
    once: (_event: string, listener: () => void) => {
      destroyed = listener;
    },
  } as unknown as WebContents;
  const pages: FakeRecordingPages = {
    held: [],
    released: [],
    get handlers() {
      return handlers;
    },
    shown: true,
    contents: (tabId) => (tabId === "gone" ? null : contents),
    holdForCapture: (tabId) => {
      if (!pages.shown) return false;
      pages.held.push(tabId);
      return true;
    },
    releaseFromCapture: (tabId) => {
      pages.released.push(tabId);
    },
    appSession: () => session,
    closeTab: () => destroyed?.(),
  };
  return pages;
}
