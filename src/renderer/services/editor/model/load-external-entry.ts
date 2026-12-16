import { absolutePathToFileUri } from "../../../../shared/fs/file-uri";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import { requireMonaco } from "../runtime/monaco-singleton";
import { ensureModelWithContent } from "./ensure-model";
import { errorCodeFromUnknown } from "./entry";
import { decodeFileContent } from "./file-loader";
import type { ModelEntry } from "./types";

export function createExternalEntry(
  input: {
    workspaceId: string;
    filePath: string;
  },
  cacheUri: string,
): ModelEntry {
  const lspUri = absolutePathToFileUri(input.filePath);
  const monaco = requireMonaco();
  const monacoUri = monaco.Uri.parse(cacheUri);

  const entry: ModelEntry = {
    input: {
      workspaceId: input.workspaceId,
      filePath: input.filePath,
      origin: "external",
      readOnly: true,
    },
    cacheUri,
    lspUri,
    monacoUri,
    languageId: "",
    refCount: 0,
    version: 1,
    phase: "loading",
    model: null,
    lastLoadedValue: "",
    loadPromise: Promise.resolve(),
    lspOpened: false,
    disposed: false,
    subscribers: new Set(),
    origin: "external",
    readOnly: true,
    originatingWorkspaceId: input.workspaceId,
  };

  entry.loadPromise = loadExternalContent(entry, monaco);
  return entry;
}

async function loadExternalContent(
  entry: ModelEntry,
  monaco: ReturnType<typeof requireMonaco>,
): Promise<void> {
  const { input, monacoUri } = entry;
  try {
    const result = unwrapIpcResult(
      await ipcCallResult("fs", "readExternal", {
        workspaceId: input.workspaceId,
        absolutePath: input.filePath,
      }),
    );

    if (entry.disposed) return;
    if (result.kind === "missing") {
      entry.phase = "error";
      entry.errorCode = "NOT_FOUND";
      return;
    }

    if (result.isBinary) {
      entry.phase = "binary";
      return;
    }

    const { kind: _kind, ...read } = result;
    const decoded = decodeFileContent(read);
    const model = ensureModelWithContent(monaco, monacoUri, decoded.content);

    entry.model = model;
    entry.encoding = decoded.encoding;
    entry.languageId = model.getLanguageId();
    entry.phase = "ready";
    entry.lastLoadedValue = model.getValue();
  } catch (error) {
    if (entry.disposed) return;
    entry.phase = "error";
    entry.errorCode = errorCodeFromUnknown(error);
  }
}
