import type { Session, WebContents } from "electron";
import type { RecordingPages } from "../../../../../src/main/features/browser/recordings";

export interface FakeRecordingPages extends RecordingPages {
  readonly held: string[];
  refuseStray(): unknown[][];
  readonly handlers: number;
  shown: boolean;
  closeTab(): void;
}

export function fakeRecordingPages(): FakeRecordingPages {
  let destroyed: (() => void) | null = null;
  let handlers = 0;
  let handler: ((request: unknown, callback: (...answer: unknown[]) => void) => void) | null = null;
  const session = {
    setDisplayMediaRequestHandler: (given: typeof handler) => {
      handlers++;
      handler = given;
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
    refuseStray: () => {
      const answers: unknown[][] = [];
      handler?.({}, (...answer) => answers.push(answer));
      return answers;
    },
    appSession: () => session,
    closeTab: () => destroyed?.(),
  };
  return pages;
}
