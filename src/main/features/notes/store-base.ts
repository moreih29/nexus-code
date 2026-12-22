import { promises as fs } from "node:fs";
import * as path from "node:path";
import { withAnswerCard } from "../../../shared/notes/answer-card";
import { withLineReport } from "../../../shared/notes/line-report";
import {
  NOTE_ID_RE,
  type NoteContent,
  type NoteFile,
  type NoteLocation,
  type NoteSaveChange,
  type NoteSummary,
} from "../../../shared/notes/types";

import {
  EMPTY_DOC,
  exists,
  indexNote,
  type LinkIndex,
  type LinksFile,
  locationDirName,
  log,
  NoteError,
  newNoteId,
  readdirSafe,
  readNote,
  type SavedLineReport,
  summaryOf,
  writeAtomic,
  writeNote,
} from "./store-support";
import { recordingSummary } from "./store-transcript";

export abstract class NotesStoreBase {
  protected readonly documentTurns = new Map<string, Promise<void>>();

  protected readonly savedCards = new Map<string, Map<string, number>>();

  protected readonly savedReports = new Map<string, Map<string, SavedLineReport>>();

  private readonly editedAt = new Map<string, number>();

  protected readonly transcriptTurns = new Map<string, Promise<void>>();

  protected readonly linkTurns = new Map<string, Promise<void>>();

  protected readonly linkIndexes = new Map<string, LinkIndex>();

  constructor(
    readonly root: string,
    private readonly trash?: (dir: string) => Promise<void>,
  ) {}

  locationDir(location: NoteLocation): string {
    return path.join(this.root, locationDirName(location.key));
  }

  noteDir(location: NoteLocation, id: string): string {
    if (!NOTE_ID_RE.test(id)) throw new NoteError("bad-request", `not a note id: ${id}`);
    return path.join(this.locationDir(location), id);
  }

  async list(location: NoteLocation): Promise<NoteSummary[]> {
    const dir = this.locationDir(location);
    const names = await readdirSafe(dir);
    const out: NoteSummary[] = [];
    for (const name of names) {
      if (!NOTE_ID_RE.test(name)) continue;
      const noteDir = path.join(dir, name);
      const note = await readNote(noteDir).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") log.warn(`note ${name} is not listed: ${error}`);
        return null;
      });
      if (note) out.push(summaryOf(note, await recordingSummary(noteDir)));
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async create(location: NoteLocation, title = "", id = newNoteId()): Promise<NoteContent> {
    const now = Date.now();
    const dir = this.noteDir(location, id);
    await fs.mkdir(dir, { recursive: true });
    await this.touchLocation(location);
    const note: NoteFile = {
      version: 1,
      id,
      title,
      createdAt: now,
      updatedAt: now,
      doc: EMPTY_DOC,
    };
    await writeNote(dir, note);
    return { ...summaryOf(note), doc: note.doc, dir };
  }

  async read(location: NoteLocation, id: string): Promise<NoteContent> {
    const dir = this.noteDir(location, id);
    const note = await readNote(dir).catch(() => {
      throw new NoteError("not-found", `no note ${id}`);
    });
    return { ...summaryOf(note, await recordingSummary(dir)), doc: note.doc, dir };
  }

  async save(location: NoteLocation, id: string, change: NoteSaveChange): Promise<NoteSummary> {
    const dir = this.noteDir(location, id);
    return this.queueWrite(this.documentTurns, dir, async () => {
      const { doc, seenUpdatedAt } = change;
      if (doc && seenUpdatedAt !== undefined && (this.editedAt.get(dir) ?? 0) > seenUpdatedAt)
        throw new NoteError("conflict", "The note was changed in another tab.");
      return this.saveNote(location, id, dir, change, (updatedAt) => {
        if (doc) this.editedAt.set(dir, updatedAt);
      });
    });
  }

  protected async saveNote(
    location: NoteLocation,
    id: string,
    dir: string,
    change: NoteSaveChange,
    onDocumentWritten?: (updatedAt: number) => void,
  ): Promise<NoteSummary> {
    const note = await readNote(dir).catch(() => {
      throw new NoteError("not-found", `no note ${id}`);
    });
    if (change.title !== undefined) note.title = change.title.slice(0, 500);
    if (change.doc !== undefined) {
      if (change.doc?.type !== "doc") throw new NoteError("bad-request", "not a document");
      const previousDoc = note.doc;
      note.doc = change.doc;
      if (change.baseUpdatedAt !== undefined) {
        const base = change.baseUpdatedAt;
        const cards = this.savedCards.get(dir);
        if (cards) {
          for (const block of previousDoc.content ?? []) {
            const linkId = block.attrs?.nexusLink;
            if (
              block.type === "blockquote" &&
              typeof linkId === "string" &&
              (cards.get(linkId) ?? 0) > base
            ) {
              note.doc = withAnswerCard(note.doc, block);
            }
          }
        }
        for (const saved of this.savedReports.get(dir)?.values() ?? []) {
          if (saved.updatedAt <= base) continue;
          note.doc = withLineReport(note.doc, {
            ...saved.report,
            check: saved.checkedAt !== undefined && saved.checkedAt > base,
          });
        }
      }
    }
    note.updatedAt = Math.max(Date.now(), note.updatedAt + 1);
    await writeNote(dir, note, onDocumentWritten);
    await this.touchLocation(location);
    return summaryOf(note, await recordingSummary(dir));
  }

  async remove(location: NoteLocation, id: string): Promise<void> {
    const dir = this.noteDir(location, id);
    await this.queueWrite(this.linkTurns, location.key, async () => {
      if (await exists(dir)) await this.discard(dir);
      this.savedReports.delete(dir);
      this.savedCards.delete(dir);
      this.editedAt.delete(dir);
      const index = this.linkIndexes.get(location.key);
      if (index) indexNote(index, id, []);
    });
  }

  protected queueWrite<T>(
    turns: Map<string, Promise<void>>,
    dir: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const turn = (turns.get(dir) ?? Promise.resolve()).then(work);
    const settled = turn.then(
      () => {},
      () => {},
    );
    turns.set(dir, settled);
    void settled.then(() => {
      if (turns.get(dir) === settled) turns.delete(dir);
    });
    return turn;
  }

  assetPath(location: NoteLocation, id: string, src: string): string {
    const dir = this.noteDir(location, id);
    const full = path.resolve(dir, src);
    if (!full.startsWith(dir + path.sep))
      throw new NoteError("bad-request", `outside the note: ${src}`);
    return full;
  }

  async readAsset(location: NoteLocation, id: string, src: string): Promise<Buffer> {
    return fs.readFile(this.assetPath(location, id, src)).catch(() => {
      throw new NoteError("not-found", `no ${src} in note ${id}`);
    });
  }

  protected async touchLocation(location: NoteLocation): Promise<void> {
    const dir = this.locationDir(location);
    await fs.mkdir(dir, { recursive: true });
    await writeAtomic(path.join(dir, "location.json"), `${JSON.stringify(location, null, 2)}\n`);
  }

  protected async discard(dir: string): Promise<void> {
    if (this.trash) {
      try {
        await this.trash(dir);
        return;
      } catch {}
    }
    await fs.rm(dir, { recursive: true, force: true });
  }

  protected abstract editLinks<T>(
    location: NoteLocation,
    id: string,
    edit: (file: LinksFile, dir: string) => Promise<T>,
  ): Promise<T>;
  protected abstract refreshLinkIndex(locationKey: string, noteId: string, file: LinksFile): void;
}
