import type * as Monaco from "monaco-editor";
import { z } from "zod";
import { parseUntitledCacheUri, parseWorkspaceUri } from "../../../../shared/fs/workspace-uri";
import { type KeptWork, keptWork } from "../../kept-work";
import { isTextEncoding } from "../encoding/text-encoding";
import {
  getDirtyEntry,
  listDirtyCacheUris,
  subscribeAllSaved,
  updateLoadedMetadata,
} from "./dirty-tracker";
import { setEncodingOverride } from "./file-loader";
import type { ModelEntry } from "./types";

const DISCARDED = "nexus.discardedFiles";
const MAX_KEPT_CHARS = 10_000_000;
const LF: Monaco.editor.EndOfLineSequence.LF = 0;
const CRLF: Monaco.editor.EndOfLineSequence.CRLF = 1;

const followed = new Map<string, () => void>();

const BufferSchema = z.object({
  text: z.string(),
  mtime: z.string(),
  size: z.number(),
  encoding: z.string().refine(isTextEncoding).optional(),
});

function restore(entry: ModelEntry, model: Monaco.editor.ITextModel, work: KeptWork): void {
  const kept = BufferSchema.safeParse(work.get("buffer", entry.cacheUri));
  if (!kept.success || kept.data.text === model.getValue()) return;
  const { text, mtime, size, encoding } = kept.data;
  const loaded = getDirtyEntry(entry.cacheUri);
  if (encoding && encoding !== entry.encoding) {
    setEncodingOverride(entry.input, encoding);
    entry.encoding = encoding;
  }
  if (text.includes("\n")) model.setEOL(text.includes("\r\n") ? CRLF : LF);
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
  if (!loaded || (loaded.loadedMtime === mtime && loaded.loadedSize === size)) return;
  entry.diskDiverged = { mtime: loaded.loadedMtime, size: loaded.loadedSize };
  updateLoadedMetadata(entry.cacheUri, mtime, size);
}

export function hasKeptText(cacheUri: string, work: KeptWork = keptWork): boolean {
  return BufferSchema.safeParse(work.get("buffer", cacheUri)).success;
}

export function keepBuffer(
  entry: ModelEntry,
  model: Monaco.editor.ITextModel,
  work: KeptWork = keptWork,
): void {
  if (entry.readOnly) return;
  const { cacheUri } = entry;
  restore(entry, model, work);
  const note = () => {
    const dirty = getDirtyEntry(cacheUri);
    if (!dirty?.isDirty) return work.forget("buffer", cacheUri);
    work.keep("buffer", cacheUri, () => {
      const text = model.isDisposed() ? undefined : model.getValue();
      if (text === undefined || text.length > MAX_KEPT_CHARS) return undefined;
      return {
        text,
        mtime: dirty.loadedMtime,
        size: dirty.loadedSize,
        ...(entry.encoding && { encoding: entry.encoding }),
      };
    });
  };
  note();
  followed.get(cacheUri)?.();
  followed.set(
    cacheUri,
    subscribeAllSaved((saved) => {
      if (saved.cacheUri === cacheUri) note();
    }),
  );
  model.onDidChangeContent(note);
}

export function forgetBuffer(cacheUri: string, work: KeptWork = keptWork): void {
  followed.get(cacheUri)?.();
  followed.delete(cacheUri);
  work.forget("buffer", cacheUri);
}

export function keptBuffers(work: KeptWork = keptWork) {
  return work.all("buffer").flatMap(([cacheUri]) => {
    const file = parseWorkspaceUri(cacheUri) ?? parseUntitledCacheUri(cacheUri);
    return file ? [{ cacheUri, ...file }] : [];
  });
}

export function rememberDiscardedBuffers(): void {
  const dirty = listDirtyCacheUris();
  if (dirty.length > 0) localStorage.setItem(DISCARDED, JSON.stringify(dirty));
}

export function dropDiscardedBuffers(work: KeptWork = keptWork): void {
  const discarded = localStorage.getItem(DISCARDED);
  if (discarded === null) return;
  localStorage.removeItem(DISCARDED);
  for (const uri of z.array(z.string()).catch([]).parse(JSON.parse(discarded)))
    forgetBuffer(uri, work);
}
