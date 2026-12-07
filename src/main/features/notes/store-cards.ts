import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { answerCard, hasAnswerCard, withAnswerCard } from "../../../shared/notes/answer-card";
import type {
  NewNoteLink,
  NoteConversation,
  NoteLastAnswer,
  NoteLink,
  NoteLinkEntry,
  NoteLinkPatch,
  NoteLinkTarget,
} from "../../../shared/notes/links";
import type { DocNode } from "../../../shared/notes/markdown";
import type { NoteLocation } from "../../../shared/notes/types";
import { NotesStoreLinks } from "./store-links";
import {
  earlierSessions,
  exists,
  indexNote,
  type LinksFile,
  log,
  NoteError,
  newerLiveAnswer,
  newLinkEntry,
  patchLink,
  readLinks,
  readNote,
  sameLiveConversation,
  sameTab,
  tabLinkKey,
  writeLinks,
} from "./store-support";

export abstract class NotesStoreCards extends NotesStoreLinks {
  async saveAnswer(
    location: NoteLocation,
    noteId: string,
    source: Omit<NewNoteLink, "kind"> & { messageId: string },
    blocks: DocNode[],
    documentWritten: (block: DocNode, updatedAt: number) => void,
  ): Promise<void> {
    await this.saveCard(location, noteId, { ...source, kind: "card" }, blocks, documentWritten);
  }

  async saveLiveCard(
    location: NoteLocation,
    noteId: string,
    source: NoteLinkTarget & Pick<NoteConversation, "agent">,
    lastAnswer: NoteLastAnswer | undefined,
    documentWritten: (block: DocNode, updatedAt: number) => void,
  ): Promise<void> {
    const title = source.title
      .replace(/\p{Cs}/gu, "")
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
      .trim();
    if (!title) throw new NoteError("bad-request", "Empty conversation title");
    await this.saveCard(
      location,
      noteId,
      { ...source, title, kind: "live", lastAnswer },
      [{ type: "paragraph", content: [{ type: "text", text: title }] }],
      documentWritten,
    );
  }

  protected async saveCard(
    location: NoteLocation,
    noteId: string,
    source: NewNoteLink & { lastAnswer?: NoteLastAnswer },
    blocks: DocNode[],
    documentWritten: (block: DocNode, updatedAt: number) => void,
  ): Promise<void> {
    await this.editLinks(location, noteId, async (file, dir) => {
      await this.queueWrite(this.documentTurns, dir, async () => {
        const note = await readNote(dir);
        const existing = Object.entries(file.conversations).find(([, link]) =>
          source.kind === "live"
            ? sameLiveConversation(link, source)
            : link.kind === "card" && link.messageId === source.messageId,
        );
        if (existing && (source.kind === "card" || hasAnswerCard(note.doc, existing[0]))) return;

        const previous = existing?.[1];
        const now = Date.now();
        const next = source.lastAnswer
          ? { ...source, lastAnswer: newerLiveAnswer(previous?.lastAnswer, source.lastAnswer, now) }
          : source;
        const id = existing?.[0] ?? newLinkEntry(file, next).id;
        const card = answerCard(id, blocks);
        if (previous) {
          file.conversations[id] = {
            ...previous,
            ...next,
            session: source.session,
            profileId: source.profileId,
            sessions: earlierSessions(previous, source.session),
            lastAnswer: next.lastAnswer ?? previous.lastAnswer,
            updatedAt: Math.max(now, previous.updatedAt + 1),
          };
        }
        await writeLinks(dir, file);
        let written = false;
        try {
          const doc = withAnswerCard(note.doc, card);
          await this.saveNote(location, noteId, dir, { doc }, (updatedAt) => {
            written = true;
            const cards = this.savedCards.get(dir) ?? new Map<string, number>();
            cards.set(id, updatedAt);
            this.savedCards.set(dir, cards);
            documentWritten(card, updatedAt);
          });
        } catch (error) {
          if (!written) {
            if (previous) file.conversations[id] = previous;
            else delete file.conversations[id];
            await writeLinks(dir, file);
          } else {
            this.refreshLinkIndex(location.key, noteId, file);
          }
          throw error;
        }
      });
    });
  }

  async updateLiveAnswer(
    location: NoteLocation,
    tab: NoteConversation & { profileId?: string },
    lastAnswer: NoteLastAnswer,
    changed: (noteId: string) => void,
  ): Promise<void> {
    await this.queueWrite(this.linkTurns, location.key, async () => {
      const { byConversation } = await this.linkIndex(location);
      const noteIds = new Set(byConversation.get(`live:${tabLinkKey(tab)}`));
      if (tab.session) {
        for (const noteId of byConversation.get(`live:session:${tab.session}`) ?? [])
          noteIds.add(noteId);
      }
      for (const noteId of noteIds) {
        const dir = this.noteDir(location, noteId);
        const file = await readLinks(dir);
        const updates: NoteLinkEntry[] = [];
        const now = Date.now();
        for (const [id, link] of Object.entries(file.conversations)) {
          if (!sameLiveConversation(link, tab)) continue;
          const next = newerLiveAnswer(link.lastAnswer, lastAnswer, now);
          if (!isDeepStrictEqual(link.lastAnswer, next))
            updates.push({ id, link: { ...link, lastAnswer: next } });
        }
        if (!updates.length) continue;
        try {
          const written = await this.queueWrite(this.documentTurns, dir, async () => {
            const { doc } = await readNote(dir);
            const present = updates.filter(({ id }) => hasAnswerCard(doc, id));
            if (!present.length) return false;
            for (const { id, link } of present) file.conversations[id] = link;
            await writeLinks(dir, file);
            return true;
          });
          if (written) changed(noteId);
        } catch (error) {
          log.warn(`Could not update live answer for note ${noteId}: ${String(error)}`);
        }
      }
    });
  }

  async updateLink(
    location: NoteLocation,
    id: string,
    linkId: string,
    patch: NoteLinkPatch,
  ): Promise<boolean> {
    return this.editLinks(location, id, async (file, dir) => {
      if (!patchLink(file, linkId, patch)) return false;
      await writeLinks(dir, file);
      return true;
    });
  }

  async updateLinksForTab(
    location: NoteLocation,
    { agent, ...tab }: NoteLinkTarget & Pick<NoteLink, "agent">,
    changed: (noteId: string) => void,
  ): Promise<void> {
    const target = { agent, ...tab };
    await this.queueWrite(this.linkTurns, location.key, async () => {
      const index = await this.linkIndex(location);
      for (const noteId of index.byConversation.get(tabLinkKey(tab)) ?? []) {
        const dir = this.noteDir(location, noteId);
        const file = await readLinks(dir);
        let dirty = false;
        for (const [id, link] of Object.entries(file.conversations)) {
          if (!sameTab(link, target)) continue;
          if (patchLink(file, id, { ...tab, profileId: tab.profileId ?? null })) dirty = true;
        }
        if (!dirty || !(await exists(path.join(dir, "note.json")))) continue;
        await writeLinks(dir, file);
        indexNote(index, noteId, Object.values(file.conversations));
        changed(noteId);
      }
    });
  }

  async removeLink(location: NoteLocation, id: string, linkId: string): Promise<boolean> {
    return this.editLinks(location, id, async (file, dir) => {
      if (!Object.hasOwn(file.conversations, linkId)) return false;
      delete file.conversations[linkId];
      await writeLinks(dir, file);
      return true;
    });
  }

  protected editLinks<T>(
    location: NoteLocation,
    id: string,
    edit: (file: LinksFile, dir: string) => Promise<T>,
  ): Promise<T> {
    const dir = this.noteDir(location, id);
    return this.queueWrite(this.linkTurns, location.key, async () => {
      await readNote(dir).catch(() => {
        throw new NoteError("not-found", `no note ${id}`);
      });
      const file = await readLinks(dir);
      const result = await edit(file, dir);
      this.refreshLinkIndex(location.key, id, file);
      return result;
    });
  }

  protected refreshLinkIndex(locationKey: string, noteId: string, file: LinksFile): void {
    const index = this.linkIndexes.get(locationKey);
    if (index) indexNote(index, noteId, Object.values(file.conversations));
  }
}
