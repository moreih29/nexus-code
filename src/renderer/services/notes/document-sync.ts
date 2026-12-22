import type { DocNode } from "../../../shared/notes/markdown";
import { mergeDocs } from "../../../shared/notes/merge";
import type { NoteContent, NoteSaveChange, NoteSummary } from "../../../shared/notes/types";

const MAX_CONFLICTS = 5;

type Latest = Pick<NoteContent, "doc" | "title" | "updatedAt">;

export interface NoteDocumentView {
  doc(): DocNode;
  show(doc: DocNode, stored: boolean): void;
  reached(updatedAt: number): void;
  normalize(doc: DocNode): DocNode;
  retitle(title: string): void;
}

export interface NoteDocumentStore {
  read(): Promise<Latest>;
  save(change: NoteSaveChange): Promise<Pick<NoteSummary, "updatedAt">>;
}

export function failureKind(error: unknown): string | undefined {
  return error instanceof Error && "kind" in error ? String(error.kind) : undefined;
}

export function createNoteDocumentSync(
  store: NoteDocumentStore,
  start: Pick<Latest, "doc" | "updatedAt">,
) {
  let synced = start.doc;
  let seen = start.updatedAt;
  let view: NoteDocumentView | undefined;
  let turn: Promise<unknown> = Promise.resolve();

  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = turn.then(work);
    turn = result.catch(() => {});
    return result;
  }

  function adopt(latest: Latest): DocNode {
    const theirs = view?.normalize(latest.doc) ?? latest.doc;
    const base = synced;
    seen = latest.updatedAt;
    synced = theirs;
    if (view) {
      const shown = view.doc();
      const merged = mergeDocs(base, shown, theirs);
      if (merged !== shown) view.show(merged, merged === theirs);
      view.reached(latest.updatedAt);
    }
    return base;
  }

  return {
    attach(shown: NoteDocumentView): () => void {
      view = shown;
      return () => {
        if (view === shown) view = undefined;
      };
    },
    startFrom(doc: DocNode): void {
      synced = doc;
    },
    save: (change: NoteSaveChange): Promise<void> =>
      inTurn(async () => {
        let next = change.doc && view ? { ...change, doc: view.doc() } : change;
        for (let conflicts = 0; ; conflicts++) {
          try {
            const saved = await store.save(next.doc ? { ...next, seenUpdatedAt: seen } : next);
            if (next.doc) {
              seen = saved.updatedAt;
              synced = next.doc;
            }
            return;
          } catch (error) {
            if (!next.doc || failureKind(error) !== "conflict" || conflicts >= MAX_CONFLICTS)
              throw error;
            const latest = await store.read();
            const mine = next.doc;
            const base = adopt(latest);
            next = {
              ...next,
              doc: mergeDocs(base, mine, synced),
              baseUpdatedAt: latest.updatedAt,
            };
          }
        }
      }),
    changedElsewhere: (updatedAt: number): Promise<void> =>
      inTurn(async () => {
        if (updatedAt <= seen) return;
        const latest = await store.read();
        if (latest.updatedAt <= seen) return;
        adopt(latest);
        view?.retitle(latest.title);
      }),
  };
}
