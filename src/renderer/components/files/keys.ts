import i18next from "i18next";
import { showToast } from "@/components/ui/toast";
import { evaluateContextKey } from "@/keybindings/context-keys";
import { openOrRevealEditor as defaultOpenOrRevealEditor } from "@/services/editor";
import { toggleExpand as defaultToggleExpand } from "@/state/operations/files";
import type { FlatItem, WorkspaceTree } from "@/state/stores/files";
import { parentOf, useFilesStore } from "@/state/stores/files";
import { openRowMenuByKey, treeStep } from "./file-tree/tree-step";

export function computeParentJumpIndex(
  flat: FlatItem[],
  currentItem: FlatItem,
  rootAbsPath: string,
): number | null {
  const parentAbs = parentOf(currentItem.absPath, rootAbsPath);
  if (parentAbs === currentItem.absPath) return null;
  const idx = flat.findIndex((i) => i.absPath === parentAbs);
  if (idx < 0) return null;
  return idx;
}

export interface FileTreeKeydownDeps {
  flat: FlatItem[];
  flatPaths: readonly string[];
  tree: WorkspaceTree | undefined;
  workspaceId: string;
  rootAbsPath: string;
  activeIndex: number;
  setActiveIndex: (next: number) => void;
  scrollToIndex: (index: number) => void;
  openOrRevealEditor?: (input: { workspaceId: string; filePath: string }) => void;
  toggleExpand?: (workspaceId: string, absPath: string) => void;
  startRename?: (absPath: string) => void;
  rowId?: (absPath: string) => string;
}

export function createFileTreeKeydownHandler(
  deps: FileTreeKeydownDeps,
): (e: React.KeyboardEvent<HTMLDivElement>) => void {
  return function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    const ke = e.nativeEvent;
    if (evaluateContextKey("inputFocus", ke) || evaluateContextKey("editorFocus", ke)) return;

    const {
      flat,
      flatPaths,
      tree,
      workspaceId,
      rootAbsPath,
      activeIndex,
      setActiveIndex,
      scrollToIndex,
      openOrRevealEditor = defaultOpenOrRevealEditor,
      toggleExpand = defaultToggleExpand,
      startRename,
      rowId,
    } = deps;
    const item = flat[activeIndex];
    if (!item) return;
    const isDir = item.node.type === "dir";
    const isMac = evaluateContextKey("isMac", ke);
    const isSelectAll = (isMac ? e.metaKey : e.ctrlKey) && e.key === "a";

    if (isSelectAll) {
      e.preventDefault();
      useFilesStore.getState().selectAllVisibleHierarchical(workspaceId, flatPaths, rootAbsPath);
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      const store = useFilesStore.getState();
      const sel = store.selection.get(workspaceId);
      const inSingleOrEmpty =
        !sel ||
        sel.focus === null ||
        (sel.anchor === sel.focus && sel.paths.size === 1 && sel.paths.has(sel.focus));
      if (inSingleOrEmpty) {
        store.clearSelection(workspaceId);
      } else {
        store.clearToFocus(workspaceId);
      }
      return;
    }

    if (rowId && openRowMenuByKey(ke, rowId(item.absPath))) return;

    const step = treeStep(e, activeIndex, flat.length, (index) => {
      const row = flat[index];
      if (!row) return null;
      return {
        isDir: row.node.type === "dir",
        isExpanded: tree?.expanded.has(row.absPath) ?? false,
        parent: computeParentJumpIndex(flat, row, rootAbsPath) ?? -1,
      };
    });
    if (step) {
      e.preventDefault();
      if (step.kind === "move") {
        setActiveIndex(step.to);
        scrollToIndex(step.to);
      } else if (step.kind === "toggle" || (step.kind === "activate" && isDir)) {
        toggleExpand(workspaceId, item.absPath);
      } else if (step.kind === "activate") {
        openOrRevealEditor({ workspaceId, filePath: item.absPath });
      }
    } else if (e.key === "F2") {
      e.preventDefault();
      const sel = useFilesStore.getState().selection.get(workspaceId);
      if (sel && sel.paths.size > 1) {
        showToast({ kind: "info", message: i18next.t("files:fileTree.renameOneAtATime") });
        return;
      }
      if (item.absPath === rootAbsPath) return;
      if (startRename) {
        startRename(item.absPath);
      } else {
        useFilesStore.getState().requestRename(item.absPath);
      }
    }
  };
}
