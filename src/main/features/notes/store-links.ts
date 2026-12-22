import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  isTaskLink,
  type LineReport,
  linkedTask,
  taskText,
  withLineReport,
} from "../../../shared/notes/line-report";
import type { NewNoteLink, NoteConversation, NoteLinkEntry } from "../../../shared/notes/links";
import {
  failedSummary,
  type RecordingSummary,
  RecordingSummarySchema,
} from "../../../shared/notes/summary";
import { NOTE_ID_RE, type NoteFile, type NoteLocation } from "../../../shared/notes/types";
import type { LinkedNote } from "../../../shared/types/notes";
import { NotesStoreBase } from "./store-base";
import {
  compactSummaries,
  encodeLinks,
  indexNote,
  LINKS_JSON,
  type LinkIndex,
  locationDirName,
  log,
  NoteError,
  newLinkEntry,
  readdirSafe,
  readJson,
  readLinks,
  readNote,
  type SavedLineReport,
  sameSession,
  sameTab,
  summariesOf,
  tabLinkKey,
  writeAtomic,
  writeLinks,
} from "./store-support";

export abstract class NotesStoreLinks extends NotesStoreBase {
  async links(location: NoteLocation, id: string): Promise<NoteLinkEntry[]> {
    const file = await readLinks(this.noteDir(location, id));
    return Object.entries(file.conversations).map(([id, link]) => ({ id, link }));
  }

  async linksOfConversation(location: NoteLocation, tab: NoteConversation): Promise<LinkedNote[]> {
    const matches = await this.conversationNotes(location, tab);
    return matches
      .map(({ note, links }) => {
        const line = links
          .filter(({ link }) => isTaskLink(link))
          .map(({ id }) => taskText(linkedTask(note.doc, id)))
          .find((text) => text.trim());
        return {
          noteId: note.id,
          title: note.title,
          updatedAt: links[0].link.updatedAt,
          ...(line ? { line } : {}),
          ...(links.every(({ link }) => link.kind === "mention" || link.kind === "selection")
            ? { mentionedOnly: true as const }
            : {}),
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt || b.noteId.localeCompare(a.noteId));
  }

  async reportTargets(location: NoteLocation, tab: NoteConversation) {
    const matches = await this.conversationNotes(location, tab);
    return matches.flatMap(({ note, links }) =>
      links
        .filter(({ link }) => isTaskLink(link))
        .map(({ id }) => ({
          noteId: note.id,
          linkId: id,
        })),
    );
  }

  protected conversationNotes(location: NoteLocation, tab: NoteConversation) {
    return this.queueWrite(this.linkTurns, location.key, async () => {
      const { byConversation } = await this.linkIndex(location);
      const noteIds = new Set(byConversation.get(tabLinkKey(tab)));
      if (tab.session) {
        for (const id of byConversation.get(`session:${tab.session}`) ?? []) noteIds.add(id);
      }
      const notes: { note: NoteFile; links: [NoteLinkEntry, ...NoteLinkEntry[]] }[] = [];
      for (const noteId of noteIds) {
        const dir = this.noteDir(location, noteId);
        const file = await readLinks(dir);
        const links = Object.entries(file.conversations)
          .filter(([, link]) => sameTab(link, tab) || sameSession(link, tab))
          .map(([id, link]) => ({ id, link }))
          .sort((a, b) => b.link.updatedAt - a.link.updatedAt);
        const [first, ...rest] = links;
        if (!first) continue;
        const note = await readNote(dir).catch(() => null);
        if (note?.id === noteId) notes.push({ note, links: [first, ...rest] });
      }
      return notes;
    });
  }

  async reportLine(
    location: NoteLocation,
    tab: NoteConversation,
    noteId: string,
    report: LineReport,
    announce?: {
      resultSaved(): void;
      documentWritten(updatedAt: number): void;
    },
  ): Promise<boolean> {
    return this.editLinks(location, noteId, async (file, dir) => {
      const link = file.conversations[report.linkId];
      if (!link || !isTaskLink(link) || !(sameTab(link, tab) || sameSession(link, tab))) {
        throw new NoteError("not-found", "No linked to-do for this conversation");
      }
      file.conversations[report.linkId] = { ...link, result: report.result };
      await writeLinks(dir, file);
      announce?.resultSaved();
      return this.queueWrite(this.documentTurns, dir, async () => {
        const note = await readNote(dir);
        const doc = withLineReport(note.doc, report);
        if (doc === note.doc) return false;
        await this.saveNote(location, noteId, dir, { doc }, (updatedAt) => {
          const reports = this.savedReports.get(dir) ?? new Map<string, SavedLineReport>();
          const checkedAt = report.check ? updatedAt : reports.get(report.linkId)?.checkedAt;
          reports.set(report.linkId, { report, updatedAt, checkedAt });
          this.savedReports.set(dir, reports);
          announce?.documentWritten(updatedAt);
        });
        return true;
      });
    });
  }

  protected async linkIndex(location: NoteLocation): Promise<LinkIndex> {
    const cached = this.linkIndexes.get(location.key);
    if (cached) return cached;
    const index: LinkIndex = { byConversation: new Map(), byNote: new Map() };
    for (const noteId of await readdirSafe(this.locationDir(location))) {
      if (!NOTE_ID_RE.test(noteId)) continue;
      const file = await readLinks(this.noteDir(location, noteId));
      indexNote(index, noteId, Object.values(file.conversations));
    }
    this.linkIndexes.set(location.key, index);
    return index;
  }

  async summaries(location: NoteLocation, id: string): Promise<Record<string, RecordingSummary>> {
    return summariesOf(await readLinks(this.noteDir(location, id)));
  }

  async editSummary(
    location: NoteLocation,
    id: string,
    recordingId: string,
    edit: (
      current: RecordingSummary | undefined,
      inHistory: boolean,
    ) => Promise<
      | {
          next: RecordingSummary;
          updateDocument?: () => Promise<void>;
        }
      | undefined
    >,
  ): Promise<RecordingSummary | undefined> {
    return this.editLinks(location, id, async (file, dir) => {
      const current = RecordingSummarySchema.safeParse(file.summaries[recordingId]).data;
      const change = await edit(current, file.summaryHistory?.includes(recordingId) ?? false);
      if (!change) return undefined;
      const next = RecordingSummarySchema.parse(change.next);
      file.summaries[recordingId] = next;
      compactSummaries(file);
      const data = encodeLinks(file);
      await change.updateDocument?.();
      await writeAtomic(path.join(dir, LINKS_JSON), data, true);
      return next;
    });
  }

  async recoverSummaries(
    recovered: (
      locationKey: string,
      noteId: string,
      recordingId: string,
      state: RecordingSummary,
    ) => void,
  ): Promise<void> {
    for (const dirName of await readdirSafe(this.root)) {
      if (!/^[a-f0-9]{16}$/.test(dirName)) continue;
      const locationDir = path.join(this.root, dirName);
      const location = await readJson<NoteLocation>(path.join(locationDir, "location.json")).catch(
        () => null,
      );
      if (typeof location?.key !== "string" || locationDirName(location.key) !== dirName) continue;
      for (const noteId of await readdirSafe(locationDir)) {
        if (!NOTE_ID_RE.test(noteId)) continue;
        const dir = path.join(locationDir, noteId);
        await this.queueWrite(this.linkTurns, location.key, async () => {
          const file = await readLinks(dir);
          const previous = file.summaries;
          const history = file.summaryHistory;
          const interrupted: [string, RecordingSummary][] = [];
          const summaries = summariesOf(file);
          for (const [recordingId, state] of Object.entries(summaries)) {
            if (state.state !== "running") continue;
            const next = failedSummary(state, { kind: "interrupted" });
            summaries[recordingId] = next;
            interrupted.push([recordingId, next]);
          }
          compactSummaries(file, summaries);
          if (
            isDeepStrictEqual(file.summaries, previous) &&
            isDeepStrictEqual(file.summaryHistory, history)
          )
            return;
          await writeLinks(dir, file);
          this.refreshLinkIndex(location.key, noteId, file);
          for (const [recordingId, state] of interrupted) {
            if (Object.hasOwn(file.summaries, recordingId))
              recovered(location.key, noteId, recordingId, state);
          }
        }).catch((error) => log.warn(`Could not recover note summary: ${String(error)}`));
      }
    }
  }

  async addLink(
    location: NoteLocation,
    id: string,
    link: NewNoteLink,
    touchExisting?: true | string,
  ): Promise<NoteLinkEntry> {
    return this.editLinks(location, id, async (file, dir) => {
      if (touchExisting || link.kind === "mention") {
        const entries = Object.entries(file.conversations);
        const existing =
          entries.find(
            ([, current]) =>
              sameTab(current, link) && (touchExisting || current.kind === link.kind),
          ) ??
          entries.find(
            ([linkId, current]) => linkId === touchExisting && sameSession(current, link),
          );
        if (existing) {
          const [linkId, current] = existing;
          const touched = { ...current, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
          file.conversations[linkId] = touched;
          await writeLinks(dir, file);
          return { id: linkId, link: touched };
        }
      }
      const entry = newLinkEntry(file, link);
      await writeLinks(dir, file);
      return entry;
    });
  }
}
