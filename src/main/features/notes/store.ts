import { promises as fs, constants as fsConstants } from "node:fs";
import * as path from "node:path";
import { withBlocks } from "../../../shared/notes/insert";
import type { DocNode } from "../../../shared/notes/markdown";
import { protectedSummaryBlock } from "../../../shared/notes/summary-blocks";
import {
  RECORDING_ID_RE,
  TAKE_FILE_RE,
  type TranscriptEdit,
  type TranscriptFile,
} from "../../../shared/notes/transcript";
import { transcriptMarkdown } from "../../../shared/notes/transcript-markdown";
import {
  imageBlock,
  NOTE_DIRS,
  NOTE_ID_RE,
  type NoteAsset,
  type NoteLocation,
  type NoteStorageEntry,
  SKETCH_ID_RE,
} from "../../../shared/notes/types";
import { NotesStoreCards } from "./store-cards";
import {
  assetsOf,
  claimFree,
  EMPTY_DOC,
  exists,
  LINKS_JSON,
  locationDirName,
  NoteError,
  newSketchId,
  noteGone,
  PRUNE_AFTER_MS,
  readdirSafe,
  readJson,
  readNote,
  safeName,
  sizeOf,
  stamp,
  writeAtomic,
} from "./store-support";
import {
  keepUnreadableTranscript,
  readTranscript,
  sameRecording,
  TRANSCRIPT_JSON,
  TRANSCRIPT_MD,
} from "./store-transcript";
import {
  dropStaleAudioParts,
  receiveTakeAudio,
  type TakeAudioPart,
  type TakeAudioReceived,
  withStoredAudio,
} from "./take-audio";

export {
  assetsOf,
  countsOf,
  excerptOf,
  locationDirName,
  NoteError,
  newNoteId,
  newSketchId,
  noteMarkdown,
  PRUNE_AFTER_MS,
  safeName,
} from "./store-support";

export class NotesStore extends NotesStoreCards {
  async addFile(location: NoteLocation, id: string, source: string): Promise<NoteAsset> {
    const stat = await fs.stat(source).catch(() => null);
    if (!stat?.isFile()) throw new NoteError("bad-request", `not a file: ${source}`);
    const sub = path.join(this.noteDir(location, id), NOTE_DIRS.files);
    await fs.mkdir(sub, { recursive: true });
    const name = await claimFree(sub, safeName(path.basename(source)), (file) =>
      fs.copyFile(source, file, fsConstants.COPYFILE_EXCL),
    );
    return { src: `${NOTE_DIRS.files}/${name}`, name, size: stat.size };
  }

  async addImage(
    location: NoteLocation,
    id: string,
    bytes: Uint8Array,
    ext: string,
    name?: string,
  ): Promise<NoteAsset> {
    if (!/^(png|jpe?g|gif|webp)$/.test(ext))
      throw new NoteError("bad-request", `not an image: ${ext}`);
    const sub = path.join(this.noteDir(location, id), NOTE_DIRS.images);
    await fs.mkdir(sub, { recursive: true });
    const base = name ? safeName(name).replace(/\.[^.]*$/, "") : `image-${stamp()}`;
    const file = await claimFree(sub, `${base}.${ext}`, (target) =>
      fs.writeFile(target, bytes, { flag: "wx" }),
    );
    return { src: `${NOTE_DIRS.images}/${file}`, name: file, size: bytes.byteLength };
  }

  async addPhoto(
    location: NoteLocation,
    id: string,
    bytes: Uint8Array,
    ext: string,
    name?: string,
  ): Promise<NoteAsset> {
    await this.read(location, id);
    const asset = await this.addImage(location, id, bytes, ext, name ?? `photo-${stamp()}`);
    await this.appendBlocks(location, id, [imageBlock(asset)]);
    return asset;
  }

  async appendBlocks(
    location: NoteLocation,
    id: string,
    blocks: DocNode[],
    under?: string,
  ): Promise<void> {
    const dir = this.noteDir(location, id);
    await this.queueWrite(this.documentTurns, dir, async () => {
      const note = await this.read(location, id);
      const doc = withBlocks(note.doc, blocks, under);
      if (!doc) throw new NoteError("bad-request", `no heading "${under}" in the note`);
      await this.saveNote(location, id, dir, { doc });
    });
  }

  async removeBlocksByOrigin(location: NoteLocation, id: string, origin: string): Promise<number> {
    const dir = this.noteDir(location, id);
    return this.queueWrite(this.documentTurns, dir, async () => {
      const { doc } = await this.read(location, id);
      const previous = doc.content ?? [];
      if (
        previous.some(
          (block) => block.attrs?.nexusOrigin === origin && protectedSummaryBlock(block),
        )
      )
        throw new NoteError("conflict", "Summary contains edits or linked tasks");
      const content = previous.filter((block) => block.attrs?.nexusOrigin !== origin);
      const removed = previous.length - content.length;
      if (removed) {
        await this.saveNote(location, id, dir, {
          doc: content.length ? { ...doc, content } : EMPTY_DOC,
        });
      }
      return removed;
    });
  }

  async addFileBytes(
    location: NoteLocation,
    id: string,
    bytes: Uint8Array,
    name: string,
  ): Promise<NoteAsset> {
    const sub = path.join(this.noteDir(location, id), NOTE_DIRS.files);
    await fs.mkdir(sub, { recursive: true });
    const file = await claimFree(sub, safeName(name), (target) =>
      fs.writeFile(target, bytes, { flag: "wx" }),
    );
    return { src: `${NOTE_DIRS.files}/${file}`, name: file, size: bytes.byteLength };
  }

  async saveSketch(
    location: NoteLocation,
    id: string,
    sketch: { id?: string; scene: string; svg: string },
  ): Promise<{ id: string; src: string; scene: string }> {
    const sketchId = sketch.id ?? newSketchId();
    if (!SKETCH_ID_RE.test(sketchId))
      throw new NoteError("bad-request", `not a sketch id: ${sketchId}`);
    const sub = path.join(this.noteDir(location, id), NOTE_DIRS.sketches);
    await fs.mkdir(sub, { recursive: true });
    await writeAtomic(path.join(sub, `${sketchId}.excalidraw`), sketch.scene);
    await writeAtomic(path.join(sub, `${sketchId}.svg`), sketch.svg);
    return {
      id: sketchId,
      src: `${NOTE_DIRS.sketches}/${sketchId}.svg`,
      scene: `${NOTE_DIRS.sketches}/${sketchId}.excalidraw`,
    };
  }

  async readTranscript(location: NoteLocation, id: string): Promise<TranscriptFile> {
    return readTranscript(this.noteDir(location, id));
  }

  async saveTranscript(location: NoteLocation, id: string, file: TranscriptFile): Promise<void> {
    const dir = this.noteDir(location, id);
    await this.queueWrite(this.transcriptTurns, dir, () => this.writeTranscript(dir, id, file));
  }

  async editTranscript(
    location: NoteLocation,
    id: string,
    edits: readonly TranscriptEdit[],
  ): Promise<void> {
    if (!edits.length) return;
    const dir = this.noteDir(location, id);
    await this.queueWrite(this.transcriptTurns, dir, async () => {
      const file = await readTranscript(dir);
      const recordings = new Map(file.recordings.map((recording) => [recording.id, recording]));
      for (const { id: recordingId, before, after } of edits) {
        if ((before && before.id !== recordingId) || (after && after.id !== recordingId))
          throw new NoteError("bad-request", "transcript edit has a different recording ID");
        const current = recordings.get(recordingId);
        if (sameRecording(current, after)) continue;
        const unchanged = sameRecording(current, before);
        const next = unchanged ? after : withStoredAudio(current, before, after);
        if (!unchanged && !next)
          throw new NoteError("conflict", "The recording was changed in another window.");
        if (next) recordings.set(recordingId, next);
        else recordings.delete(recordingId);
      }
      await this.writeTranscript(dir, id, { ...file, recordings: [...recordings.values()] });
    });
  }

  protected async writeTranscript(dir: string, id: string, file: TranscriptFile): Promise<void> {
    const note = await readNote(dir).catch(noteGone(id));
    await keepUnreadableTranscript(dir);
    await writeAtomic(path.join(dir, TRANSCRIPT_MD), transcriptMarkdown(file, note.title));
    await writeAtomic(path.join(dir, TRANSCRIPT_JSON), `${JSON.stringify(file)}\n`, true);
  }

  async receiveTakeAudio(
    location: NoteLocation,
    id: string,
    part: TakeAudioPart,
  ): Promise<TakeAudioReceived> {
    const dir = this.noteDir(location, id);
    if (!(await exists(path.join(dir, "note.json"))))
      throw new NoteError("not-found", `no note ${id}`);
    return this.queueWrite(this.transcriptTurns, dir, async () =>
      receiveTakeAudio(dir, await readTranscript(dir), part, (next) =>
        this.writeTranscript(dir, id, next),
      ),
    );
  }

  dropStaleAudioParts(now = Date.now()): Promise<number> {
    return dropStaleAudioParts(this.root, now);
  }

  async recordingSizes(location: NoteLocation, id: string, files: readonly string[]) {
    return Promise.all(
      files.map(async (file) => {
        if (!TAKE_FILE_RE.test(file)) return 0;
        const stat = await fs.stat(this.assetPath(location, id, file)).catch(() => null);
        return stat?.isFile() ? stat.size : 0;
      }),
    );
  }

  async hasRecordingAudio(
    location: NoteLocation,
    id: string,
    files: readonly string[],
  ): Promise<boolean> {
    return (
      files.length > 0 && (await this.recordingSizes(location, id, files)).every((size) => size > 0)
    );
  }

  async appendAudio(
    location: NoteLocation,
    id: string,
    file: string,
    audio: Uint8Array,
  ): Promise<void> {
    if (!TAKE_FILE_RE.test(file)) throw new NoteError("bad-request", `not a take's file: ${file}`);
    const dir = this.noteDir(location, id);
    if (!(await exists(path.join(dir, "note.json"))))
      throw new NoteError("not-found", `no note ${id}`);
    await fs.mkdir(path.join(dir, NOTE_DIRS.recordings), { recursive: true });
    const target = path.join(dir, file);
    const size = await fs.stat(target).then(
      (stat) => stat.size,
      () => 0,
    );
    try {
      await fs.appendFile(target, audio);
    } catch (error) {
      await fs.truncate(target, size).catch(() => {});
      throw error;
    }
  }

  async removeRecording(
    location: NoteLocation,
    id: string,
    recordingId: string,
    text = false,
  ): Promise<TranscriptFile> {
    if (!RECORDING_ID_RE.test(recordingId))
      throw new NoteError("bad-request", `not a recording id: ${recordingId}`);
    const dir = this.noteDir(location, id);
    return this.queueWrite(this.transcriptTurns, dir, async () => {
      const file = await readTranscript(dir);
      for (const name of await readdirSafe(path.join(dir, NOTE_DIRS.recordings))) {
        if (name.startsWith(`${recordingId}-`))
          await this.discard(path.join(dir, NOTE_DIRS.recordings, name));
      }
      const next: TranscriptFile = {
        ...file,
        recordings: text
          ? file.recordings.filter((r) => r.id !== recordingId)
          : file.recordings.map((r) => (r.id === recordingId ? { ...r, audioRemoved: true } : r)),
      };
      await this.writeTranscript(dir, id, next);
      return next;
    });
  }

  async prune(location: NoteLocation, id: string, now = Date.now()): Promise<string[]> {
    const dir = this.noteDir(location, id);
    const note = await readNote(dir).catch(noteGone(id));
    const used = assetsOf(note.doc);
    const unused: string[] = [];
    for (const sub of [NOTE_DIRS.sketches, NOTE_DIRS.files, NOTE_DIRS.images]) {
      for (const name of await readdirSafe(path.join(dir, sub))) {
        const src = `${sub}/${name}`;
        if (used.has(src)) continue;
        const stat = await fs.stat(path.join(dir, src)).catch(() => null);
        if (!stat?.isFile() || now - stat.mtimeMs < PRUNE_AFTER_MS) continue;
        unused.push(src);
      }
    }
    for (const src of unused) await this.discard(path.join(dir, src));
    return unused;
  }

  async storage(): Promise<NoteStorageEntry[]> {
    const out: NoteStorageEntry[] = [];
    for (const name of await readdirSafe(this.root)) {
      const dir = path.join(this.root, name);
      const location = await readJson<NoteLocation>(path.join(dir, "location.json")).catch(
        () => null,
      );
      if (!location) continue;
      const entry: NoteStorageEntry = {
        location,
        notes: 0,
        bytes: { text: 0, sketches: 0, files: 0, images: 0, recordings: 0 },
        updatedAt: 0,
      };
      for (const id of await readdirSafe(dir)) {
        if (!NOTE_ID_RE.test(id)) continue;
        const noteDir = path.join(dir, id);
        const note = await readNote(noteDir).catch(() => null);
        if (!note) continue;
        entry.notes++;
        entry.updatedAt = Math.max(entry.updatedAt, note.updatedAt);
        entry.bytes.text += await sizeOf(path.join(noteDir, "note.json"));
        entry.bytes.text += await sizeOf(path.join(noteDir, "note.md"));
        entry.bytes.text += await sizeOf(path.join(noteDir, LINKS_JSON));
        entry.bytes.text += await sizeOf(path.join(noteDir, TRANSCRIPT_JSON));
        entry.bytes.text += await sizeOf(path.join(noteDir, TRANSCRIPT_MD));
        entry.bytes.recordings += await sizeOf(path.join(noteDir, NOTE_DIRS.recordings));
        entry.bytes.sketches += await sizeOf(path.join(noteDir, NOTE_DIRS.sketches));
        entry.bytes.files += await sizeOf(path.join(noteDir, NOTE_DIRS.files));
        entry.bytes.images += await sizeOf(path.join(noteDir, NOTE_DIRS.images));
      }
      if (entry.notes) out.push(entry);
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async removeLocation(key: string): Promise<void> {
    const dir = path.join(this.root, locationDirName(key));
    await this.queueWrite(this.linkTurns, key, async () => {
      if (await exists(dir)) await this.discard(dir);
      this.linkIndexes.delete(key);
      for (const noteDir of this.savedReports.keys()) {
        if (path.dirname(noteDir) === dir) this.savedReports.delete(noteDir);
      }
      for (const noteDir of this.savedCards.keys()) {
        if (path.dirname(noteDir) === dir) this.savedCards.delete(noteDir);
      }
    });
  }
}
