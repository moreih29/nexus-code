import { register } from "../../infra/ipc-router";
import { noteFileCalls } from "./calls-files";
import { noteReadCalls } from "./calls-read";
import { createNotesContext, type NotesChannelOptions } from "./context";

import { NOTE_WRITE_CALLS, type NotesFeature, withNoteErrors } from "./support";
import { AUDIO_PART_SWEEP_MS } from "./take-audio";

export function registerNotesChannel(opts: NotesChannelOptions): NotesFeature {
  const ctx = createNotesContext(opts);
  const {
    store,
    writes,
    trackWrite,
    locationOf,
    changed,
    voicePrints,
    visibleNotes,
    recordings,
    pendingRecordings,
    forgetWorkspace,
    recording,
    attachPhoto,
    create,
    addRecording,
    recordingLines,
    addTakeAudio,
    remove,
    append,
    summary,
    reportLine,
    addAsset,
  } = ctx;
  const sweep = () => void store.dropStaleAudioParts().catch(() => {});
  const firstSweep = setTimeout(sweep, 60_000);
  const sweeps = setInterval(sweep, AUDIO_PART_SWEEP_MS);
  firstSweep.unref?.();
  sweeps.unref?.();
  register("notes", {
    keepOnRendererClose: NOTE_WRITE_CALLS,
    call: withNoteErrors(trackWrite, { ...noteReadCalls(ctx), ...noteFileCalls(ctx) }),
    listen: {
      changed: {},
      linksChanged: {},
      summaryChanged: {},
      summaryCompleted: {},
      blocksAdded: {},
      blocksRemoved: {},
      lineReported: {},
    },
  });

  return {
    store,
    locationOf,
    changed,
    attachPhoto,
    addRecording,
    recordingLines,
    addTakeAudio,
    remove,
    recording,
    forgetWorkspace,
    waitForWrites: async () => {
      const results = await Promise.allSettled(writes);
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
      await summary.waitForIdle();
    },
    dispose: () => {
      clearTimeout(firstSweep);
      clearInterval(sweeps);
      summary.dispose();
      visibleNotes.clear();
      pendingRecordings.clear();
      recordings.clear();
      voicePrints.stop();
    },
    create,
    append,
    reportLine,
    addAsset,
  };
}
