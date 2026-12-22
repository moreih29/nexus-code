import { createLogger } from "../../shared/log/renderer";
import { ipcCallResult, ipcListen } from "../ipc/client";
import { flushStatePersistence } from "../state/persistence";
import { flushAgentViewPersistence } from "../state/stores/agent-view";
import { chatIsWorking } from "./chat/close-confirm";
import { useChatStore } from "./chat/store";
import { keptWork } from "./kept-work";
import { finishOpenRecording } from "./notes/recorder";
import { recordingInProgress } from "./notes/recorder-state";
import { flushPendingNoteSaves } from "./notes/save";
import { flushPendingTranscripts } from "./notes/transcripts";

const ANSWER_WITHIN_MS = 1000;

const log = createLogger("window-close");

const inTime = (saved: Promise<boolean>): Promise<boolean> =>
  Promise.race([
    saved,
    new Promise<boolean>((done) => setTimeout(() => done(false), ANSWER_WITHIN_MS)),
  ]);

async function prepare(endRecording: boolean) {
  if (endRecording) await finishOpenRecording();
  const work = keptWork.flush();
  const [layout, agentView, kept, ...notes] = await Promise.all(
    [
      flushStatePersistence(),
      flushAgentViewPersistence(),
      work.then(() => true),
      flushPendingNoteSaves(),
      flushPendingTranscripts(),
    ].map(inTime),
  );
  const notesSaved = notes.every(Boolean);
  const recording = recordingInProgress();
  return {
    saved: Boolean(layout && agentView && kept && notesSaved),
    ...(!notesSaved && { notesUnsaved: true }),
    ...(recording && { recording }),
    working: Object.values(useChatStore.getState().tabs).filter(chatIsWorking).length,
  };
}

export function installClosePreparation(): () => void {
  return ipcListen("window", "prepareClose", ({ attempt, endRecording }) => {
    void (async () => {
      const answer = await prepare(endRecording === true);
      const result = await ipcCallResult("window", "closePrepared", { attempt, ...answer });
      if (!result.ok) log.warn(`Could not acknowledge window flush: ${result.message}`);
    })().catch((error: unknown) => {
      log.warn(`Could not complete window flush: ${String(error)}`);
    });
  });
}
