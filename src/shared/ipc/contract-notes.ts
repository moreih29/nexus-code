import { z } from "zod";
import { NumberSchema } from "../../../packages/remote-protocol/src/validation";
import { NoteLinkEntrySchema } from "../notes/links";
import { RecordingSummariesSchema, RecordingSummarySchema } from "../notes/summary";
import { TranscriptFileSchema } from "../notes/transcript";
import {
  VoiceNameLearnArgsSchema,
  VoiceNameMatchArgsSchema,
  VoiceNamePersonSchema,
  VoiceNamePreferencesSchema,
  VoiceNameSchema,
  VoiceNameStatusSchema,
  VoiceNameSuggestionSchema,
} from "../notes/voice-names";
import {
  LinkedNoteSchema,
  NoteAnswerResultSchema,
  NoteAssetSchema,
  NoteBlocksAddedSchema,
  NoteBlocksRemovedSchema,
  NoteChangedSchema,
  NoteContentSchema,
  NoteLineReportedSchema,
  NoteLinksChangedSchema,
  NotePhotoAddedSchema,
  NoteStorageEntrySchema,
  NoteSummaryChangedSchema,
  NoteSummaryCompletedSchema,
  NoteSummarySchema,
  NotesArgs,
} from "../types/notes";

import { type ChannelDefinition, call, listen } from "./contract-procedures";

export const notesContracts = {
  notes: {
    call: {
      list: call(NotesArgs.list, z.array(NoteSummarySchema)),
      create: call(NotesArgs.create, NoteContentSchema),
      read: call(NotesArgs.read, NoteContentSchema),
      links: call(NotesArgs.links, z.array(NoteLinkEntrySchema)),
      linksOfConversation: call(NotesArgs.linksOfConversation, z.array(LinkedNoteSchema)),
      summaries: call(NotesArgs.summaries, RecordingSummariesSchema),
      summaryVisibility: call(NotesArgs.summaryVisibility, z.void()),
      summarize: call(NotesArgs.summarize, RecordingSummarySchema.nullable()),
      cancel: call(NotesArgs.cancel, z.boolean()),
      undo: call(NotesArgs.undo, z.number().int().nonnegative()),
      dismiss: call(NotesArgs.dismiss, z.boolean()),
      addLink: call(NotesArgs.addLink, NoteLinkEntrySchema),
      saveAnswer: call(NotesArgs.saveAnswer, NoteAnswerResultSchema),
      saveLiveCard: call(NotesArgs.saveLiveCard, z.boolean()),
      updateLiveAnswer: call(NotesArgs.updateLiveAnswer, z.void()),
      updateLink: call(NotesArgs.updateLink, z.void()),
      removeLink: call(NotesArgs.removeLink, z.void()),
      save: call(NotesArgs.save, NoteSummarySchema),
      prune: call(NotesArgs.prune, z.array(z.string())),
      remove: call(NotesArgs.remove, z.void()),
      addFiles: call(NotesArgs.addFiles, z.array(NoteAssetSchema)),
      addImage: call(NotesArgs.addImage, NoteAssetSchema),
      saveSketch: call(
        NotesArgs.saveSketch,
        z.object({ id: z.string(), src: z.string(), scene: z.string() }),
      ),
      readAsset: call(NotesArgs.readAsset, z.object({ base64: z.string(), mime: z.string() })),
      openAsset: call(NotesArgs.openAsset, z.void()),
      revealAsset: call(NotesArgs.revealAsset, z.void()),
      revealNote: call(NotesArgs.revealNote, z.void()),
      pickFiles: call(NotesArgs.pickFiles, z.array(z.string())),
      storage: call(NotesArgs.storage, z.array(NoteStorageEntrySchema)),
      removeLocation: call(NotesArgs.removeLocation, z.void()),
      revealLocation: call(NotesArgs.revealLocation, z.void()),
      recording: call(NotesArgs.recording, z.void()),
      recordingAlert: call(NotesArgs.recordingAlert, z.void()),
      readTranscript: call(NotesArgs.readTranscript, TranscriptFileSchema),
      hasRecordingAudio: call(NotesArgs.hasRecordingAudio, z.boolean()),
      saveTranscript: call(NotesArgs.saveTranscript, z.void()),
      appendAudio: call(NotesArgs.appendAudio, z.void()),
      voicePrint: call(NotesArgs.voicePrint, z.array(NumberSchema).nullable()),
      removeRecording: call(NotesArgs.removeRecording, TranscriptFileSchema),
    },
    listen: {
      changed: listen(NoteChangedSchema),
      linksChanged: listen(NoteLinksChangedSchema),
      summaryChanged: listen(NoteSummaryChangedSchema),
      summaryCompleted: listen(NoteSummaryCompletedSchema),
      photoAdded: listen(NotePhotoAddedSchema),
      blocksAdded: listen(NoteBlocksAddedSchema),
      blocksRemoved: listen(NoteBlocksRemovedSchema),
      lineReported: listen(NoteLineReportedSchema),
    },
  },
  voiceMemory: {
    call: {
      status: call(z.void(), VoiceNameStatusSchema),
      list: call(z.void(), z.array(VoiceNamePersonSchema)),
      claimConsent: call(
        z.void(),
        z.object({ prompt: z.boolean(), status: VoiceNameStatusSchema }),
      ),
      consent: call(z.object({ allowed: z.boolean() }), VoiceNameStatusSchema),
      configure: call(VoiceNamePreferencesSchema, VoiceNameStatusSchema),
      match: call(VoiceNameMatchArgsSchema, z.array(VoiceNameSuggestionSchema)),
      learn: call(VoiceNameLearnArgsSchema, z.boolean()),
      remove: call(z.object({ name: VoiceNameSchema }), z.void()),
      clear: call(z.void(), z.void()),
    },
    listen: { changed: listen(VoiceNameStatusSchema) },
  },
} as const satisfies Record<string, ChannelDefinition>;
