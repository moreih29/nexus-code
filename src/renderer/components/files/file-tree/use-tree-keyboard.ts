import { useCallback } from "react";
import { treeStep } from "./tree-step";

export interface TreeKeyboardRow {
  kind: "dir" | "file" | "match" | "leaf";
  relPath: string;
  isExpanded?: boolean;
  parentRelPath?: string;
}

export interface UseTreeKeyboardOptions {
  rows: TreeKeyboardRow[];
  focusedIndex: number;
  onMove: (next: number) => void;
  onToggle: (relPath: string, expanded: boolean) => void;
  onActivate: (row: TreeKeyboardRow) => void;
}

export interface TreeRowProps {
  tabIndex: number;
  "aria-level"?: number;
  "aria-expanded"?: boolean;
  "aria-setsize"?: number;
  "aria-posinset"?: number;
  role: string;
}

export interface UseTreeKeyboardResult {
  onKeyDown: (e: KeyboardEvent) => void;
  getRowProps: (idx: number) => TreeRowProps;
}

export function handleTreeKey(
  e: Pick<KeyboardEvent, "key" | "preventDefault">,
  opts: UseTreeKeyboardOptions,
): void {
  const { rows, focusedIndex, onMove, onToggle, onActivate } = opts;
  const step = treeStep(e, focusedIndex, rows.length, (index) => {
    const row = rows[index];
    if (!row) return null;
    const { kind, isExpanded, parentRelPath } = row;
    return {
      isDir: kind === "dir",
      isExpanded: isExpanded ?? false,
      parent: parentRelPath ? rows.findIndex((each) => each.relPath === parentRelPath) : -1,
    };
  });
  if (!step) return;
  e.preventDefault();
  const current = rows[focusedIndex];
  if (step.kind === "move") onMove(step.to);
  else if (step.kind === "toggle") onToggle(current.relPath, !current.isExpanded);
  else if (step.kind === "activate") {
    if (e.key === "Enter" && current.kind === "dir") {
      onToggle(current.relPath, !current.isExpanded);
    } else onActivate(current);
  }
}

export function useTreeKeyboard(opts: UseTreeKeyboardOptions): UseTreeKeyboardResult {
  const { rows, focusedIndex, onMove, onToggle, onActivate } = opts;

  const onKeyDown = useCallback(
    (e: KeyboardEvent) => handleTreeKey(e, { rows, focusedIndex, onMove, onToggle, onActivate }),
    [rows, focusedIndex, onMove, onToggle, onActivate],
  );

  const getRowProps = useCallback(
    (idx: number): TreeRowProps => {
      return {
        role: "treeitem",
        tabIndex: idx === focusedIndex ? 0 : -1,
      };
    },
    [focusedIndex],
  );

  return { onKeyDown, getRowProps };
}
