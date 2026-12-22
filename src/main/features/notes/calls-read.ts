import { ipcOk } from "../../../shared/ipc/result";
import { answerCardBlocks } from "../../../shared/notes/answer-card";
import { validateArgs } from "../../infra/ipc-router";
import type { NotesContext } from "./context";
import { NoteError } from "./store";
import { c, type NoteCall } from "./support";

export function noteReadCalls(ctx: NotesContext): Record<string, NoteCall> {
  const {
    store,
    locationOf,
    changed,
    linksChanged,
    cardAdded,
    visibleNotes,
    noteKey,
    retitle,
    summary,
    summaryTarget,
  } = ctx;
  return {
    list: async (args: unknown) => {
      const { workspaceId } = validateArgs(c.list.args, args);
      return ipcOk(await store.list(locationOf(workspaceId)));
    },
    create: async (args: unknown) => {
      const { workspaceId, title } = validateArgs(c.create.args, args);
      const location = locationOf(workspaceId);
      const note = await store.create(location, title);
      changed({ locationKey: location.key, noteId: note.id, change: "created" });
      return ipcOk(note);
    },
    read: async (args: unknown) => {
      const { workspaceId, noteId } = validateArgs(c.read.args, args);
      return ipcOk(await store.read(locationOf(workspaceId), noteId));
    },
    links: async (args: unknown) => {
      const { workspaceId, noteId } = validateArgs(c.links.args, args);
      return ipcOk(await store.links(locationOf(workspaceId), noteId));
    },
    linksOfConversation: async (args: unknown) => {
      const tab = validateArgs(c.linksOfConversation.args, args);
      return ipcOk(await store.linksOfConversation(locationOf(tab.workspaceId), tab));
    },
    summaries: async (args: unknown) => {
      const { workspaceId, noteId } = validateArgs(c.summaries.args, args);
      return ipcOk(await summary.states(locationOf(workspaceId), noteId));
    },
    summaryVisibility: (args: unknown, ctx) => {
      const { workspaceId, noteId, tabId, visible } = validateArgs(c.summaryVisibility.args, args);
      const sender = ctx?.sender;
      if (!sender || sender.isDestroyed()) return ipcOk(undefined);
      const tabs = visibleNotes.get(sender.id);
      if (!visible) {
        tabs?.delete(tabId);
      } else {
        const key = noteKey(locationOf(workspaceId).key, noteId);
        if (tabs) tabs.set(tabId, key);
        else {
          visibleNotes.set(sender.id, new Map([[tabId, key]]));
          sender.once("destroyed", () => visibleNotes.delete(sender.id));
        }
      }
      return ipcOk(undefined);
    },
    askMeeting: async (args: unknown) => {
      const request = validateArgs(c.askMeeting.args, args);
      return ipcOk(
        await summary.ask(summaryTarget(request), request.question, request.includeMemo),
      );
    },
    summarize: async (args: unknown) => {
      const request = validateArgs(c.summarize.args, args);
      return ipcOk(await summary.summarize(summaryTarget(request), request.mode ?? "auto"));
    },
    cancel: async (args: unknown) =>
      ipcOk(await summary.cancel(summaryTarget(validateArgs(c.cancel.args, args)))),
    undo: async (args: unknown) =>
      ipcOk(await summary.undo(summaryTarget(validateArgs(c.undo.args, args)))),
    dismiss: async (args: unknown) => {
      const request = validateArgs(c.dismiss.args, args);
      return ipcOk(await summary.dismiss(summaryTarget(request), request.runId));
    },
    addLink: async (args: unknown) => {
      const { workspaceId, noteId, link, touchExisting } = validateArgs(c.addLink.args, args);
      const location = locationOf(workspaceId);
      const entry = await store.addLink(location, noteId, link, touchExisting);
      linksChanged(location.key, noteId);
      return ipcOk(entry);
    },
    saveAnswer: async (args: unknown) => {
      const request = validateArgs(c.saveAnswer.args, args);
      const location = locationOf(request.workspaceId);
      const blocks = answerCardBlocks(request.markdown, request.imageAlt);
      if (!blocks.length) throw new NoteError("bad-request", "Empty answer");
      const noteId = request.noteId ?? (await store.create(location)).id;
      let written = false;
      try {
        await store.saveAnswer(
          location,
          noteId,
          { ...request.source, workspaceId: request.workspaceId },
          blocks,
          (card, updatedAt) => {
            written = true;
            cardAdded(location.key, noteId, card, updatedAt);
          },
        );
      } catch (error) {
        if (!written && !request.noteId) await store.remove(location, noteId);
        throw error;
      } finally {
        if (written) {
          linksChanged(location.key, noteId);
          changed({
            locationKey: location.key,
            noteId,
            change: request.noteId ? "saved" : "created",
          });
        }
      }
      return ipcOk({ noteId, saved: written });
    },
    saveLiveCard: async (args: unknown) => {
      const { workspaceId, noteId, source, lastAnswer } = validateArgs(c.saveLiveCard.args, args);
      const location = locationOf(workspaceId);
      let written = false;
      try {
        await store.saveLiveCard(location, noteId, source, lastAnswer, (card, updatedAt) => {
          written = true;
          cardAdded(location.key, noteId, card, updatedAt);
        });
      } finally {
        if (written) {
          linksChanged(location.key, noteId);
          changed({ locationKey: location.key, noteId, change: "saved" });
        }
      }
      return ipcOk(written);
    },
    updateLiveAnswer: async (args: unknown) => {
      const { tab, lastAnswer } = validateArgs(c.updateLiveAnswer.args, args);
      const location = locationOf(tab.workspaceId);
      await store.updateLiveAnswer(location, tab, lastAnswer, (noteId) =>
        linksChanged(location.key, noteId),
      );
      return ipcOk(undefined);
    },
    updateLink: async (args: unknown) => {
      const update = validateArgs(c.updateLink.args, args);
      if ("tab" in update) {
        const location = locationOf(update.tab.workspaceId);
        await store.updateLinksForTab(location, update.tab, (noteId) =>
          linksChanged(location.key, noteId),
        );
      } else {
        const location = locationOf(update.workspaceId);
        if (await store.updateLink(location, update.noteId, update.linkId, update.patch))
          linksChanged(location.key, update.noteId);
      }
      return ipcOk(undefined);
    },
    removeLink: async (args: unknown) => {
      const { workspaceId, noteId, linkId } = validateArgs(c.removeLink.args, args);
      const location = locationOf(workspaceId);
      if (await store.removeLink(location, noteId, linkId)) linksChanged(location.key, noteId);
      return ipcOk(undefined);
    },
    save: async (args: unknown) => {
      const { workspaceId, noteId, title, doc, baseUpdatedAt, seenUpdatedAt } = validateArgs(
        c.save.args,
        args,
      );
      const location = locationOf(workspaceId);
      const summary = await store.save(location, noteId, {
        ...(title !== undefined ? { title } : {}),
        ...(doc !== undefined ? { doc: doc as never, baseUpdatedAt, seenUpdatedAt } : {}),
      });
      const { updatedAt } = summary;
      changed({ locationKey: location.key, noteId, change: "saved", updatedAt });
      retitle(noteId, summary.title);
      return ipcOk(summary);
    },
    prune: async (args: unknown) => {
      const { workspaceId, noteId } = validateArgs(c.prune.args, args);
      const location = locationOf(workspaceId);
      const removed = await store.prune(location, noteId);
      if (removed.length) changed({ locationKey: location.key, noteId, change: "saved" });
      return ipcOk(removed);
    },
    remove: async (args: unknown) => {
      const { workspaceId, noteId } = validateArgs(c.remove.args, args);
      const location = locationOf(workspaceId);
      await store.remove(location, noteId);
      changed({ locationKey: location.key, noteId, change: "removed" });
      return ipcOk(undefined);
    },
  };
}
