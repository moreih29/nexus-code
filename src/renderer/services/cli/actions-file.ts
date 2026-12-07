import { holdsUnsavedChanges } from "@/state/operations/tabs";
import type { Tab } from "@/state/stores/tabs";
import { untitledCacheUriFor } from "../../../shared/fs/workspace-uri";
import { TEXT_ENCODINGS } from "../editor/encoding/text-encoding";
import { getResolvedModel, reloadModelFromDisk } from "../editor/model/cache";
import { isDirty } from "../editor/model/dirty-tracker";
import { saveModel } from "../editor/save/service";
import { workingFileOfDiff } from "../editor/tabs/diff-working-file";
import type { EditorInput } from "../editor/types";
import { tabRecord } from "./action-helpers";
import { type CliUiHandler, UiRequestError } from "./handler";

type FileOp = "tab.save" | "tab.revert" | "editor.encoding";

function fileOfTab(workspaceId: string, tab: Tab): EditorInput {
  if (tab.type === "editor") return tab.props;
  if (tab.type === "editor.diff") {
    const filePath = workingFileOfDiff(tab.props);
    if (filePath !== null) return { workspaceId, filePath };
    throw new UiRequestError("that diff shows no working-tree file, so it has nothing to save");
  }
  if (tab.type === "untitled") {
    throw new UiRequestError("it has no file yet; save it in the app to name one");
  }
  throw new UiRequestError("only an editor or a diff has a file to save");
}

export function hasUnsavedChanges(workspaceId: string, tab: Tab): boolean {
  if (tab.type === "untitled") {
    return isDirty(untitledCacheUriFor(workspaceId, tab.props.untitledIndex));
  }
  return holdsUnsavedChanges(tab);
}

export const fileActionHandlers: { [K in FileOp]: CliUiHandler<K> } = {
  "tab.save": async ({ workspaceId, tabId }) => {
    const input = fileOfTab(workspaceId, tabRecord(workspaceId, tabId));
    const result = await saveModel(input);
    switch (result.kind) {
      case "saved":
      case "not-dirty":
        return { filePath: input.filePath, saved: result.kind === "saved" };
      case "no-model":
        return { filePath: input.filePath, saved: false };
      case "conflict":
        throw new UiRequestError(
          'the file changed on disk since it was opened; saving it in the app lets the user choose which to keep, and "nexus tab revert" takes what is on disk',
        );
      case "read-only":
        throw new UiRequestError("it is read-only");
      case "superseded":
        throw new UiRequestError("another save of it started first; try again");
      case "error":
        throw new UiRequestError(`it could not be saved: ${result.message}`);
    }
  },

  "tab.revert": async ({ workspaceId, tabId }) => {
    const tab = tabRecord(workspaceId, tabId);
    const input = fileOfTab(workspaceId, tab);
    if (!hasUnsavedChanges(workspaceId, tab)) return { filePath: input.filePath, reverted: false };
    const applied = await reloadModelFromDisk(input);
    return { filePath: input.filePath, reverted: applied && !hasUnsavedChanges(workspaceId, tab) };
  },

  "editor.encoding": async ({ workspaceId, tabId, reopen, saveAs }) => {
    const tab = tabRecord(workspaceId, tabId);
    if (tab.type !== "editor" || tab.props.origin === "untitled")
      throw new UiRequestError("choose a file tab");
    const input = fileOfTab(workspaceId, tab);
    const before = getResolvedModel(input);
    if (!before) throw new UiRequestError("show the file in the editor to load its encoding");
    if (reopen !== undefined || saveAs !== undefined) {
      const encoding = TEXT_ENCODINGS.find((item) => item.id === (reopen ?? saveAs))?.id;
      if (!encoding)
        throw new UiRequestError("unknown encoding; run tab encoding without flags to list them");
      if (reopen !== undefined) {
        if (isDirty(before.cacheUri))
          throw new UiRequestError("save the file before reopening it in another encoding");
        if (!(await reloadModelFromDisk(input, encoding)))
          throw new UiRequestError("could not reopen the file");
      } else {
        const saved = await saveModel(input, { encoding });
        if (saved.kind !== "saved")
          throw new UiRequestError(
            saved.kind === "error" ? saved.message : `could not save the file (${saved.kind})`,
          );
      }
    }
    const current = getResolvedModel(input);
    if (!current) throw new UiRequestError("that editor was closed");
    return {
      encoding: current.encoding,
      dirty: isDirty(current.cacheUri),
      readOnly: current.readOnly,
      choices: TEXT_ENCODINGS.map(({ id, name }) => ({ id, name })),
    };
  },
};
