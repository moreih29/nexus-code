import { CliUsageError, exactArgs } from "../args";

import type { CliCommand } from "../registry";
import {
  list,
  noteNew,
  notePath,
  noteRename,
  noteShow,
  noteStorage,
  noteStorageRemove,
  noteTranscript,
  read,
} from "./note-read";
import { noteReport } from "./note-report";
import { speakerCommand, voiceNamesDelete, voiceNamesList, voiceSuggestions } from "./note-voices";
import { noteAdd, noteRecord, noteWrite } from "./note-write";

export const noteCommands: CliCommand[] = [
  list,
  read,
  noteTranscript,
  speakerCommand("rename", "<speaker> <name>", "Name a recording's speaker", (words) => {
    const [speaker, name] = exactArgs(words, "speaker", "name") as [string, string];
    if (name.trim().length > 80) throw new CliUsageError("speaker names take up to 80 characters");
    return { op: "rename", speaker, name };
  }),
  speakerCommand("merge", "<from> <into>", "Merge two voices in a recording", (words) => {
    const [from, into] = exactArgs(words, "from", "into") as [string, string];
    return { op: "merge", from, into };
  }),
  speakerCommand(
    "move",
    "<first-line> <last-line> <speaker|new>",
    "Move a range of transcript lines to another voice",
    (words) => {
      const [first, last, into] = exactArgs(words, "first-line", "last-line", "speaker") as [
        string,
        string,
        string,
      ];
      return { op: "move", first, last, into };
    },
  ),
  speakerCommand(
    "regroup",
    "--participants N|auto",
    "Regroup recording voices using a speaker count or automatic grouping",
    (words, flags) => {
      exactArgs(words);
      if (flags.participants === "auto") return { op: "regroup", participants: "auto" };
      const participants = Number(flags.participants);
      if (!Number.isInteger(participants) || participants < 1 || participants > 50)
        throw new CliUsageError("--participants takes auto or a whole number from 1 to 50");
      return { op: "regroup", participants };
    },
  ),
  voiceSuggestions("list"),
  voiceSuggestions("accept"),
  voiceSuggestions("reject"),
  voiceNamesList,
  voiceNamesDelete,
  notePath,
  noteNew,
  noteRename,
  noteStorage,
  noteStorageRemove,
  noteShow,
  noteWrite,
  noteReport,
  noteAdd,
  noteRecord,
];
