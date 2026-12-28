export interface TreeStepRow {
  isDir: boolean;
  isExpanded: boolean;
  parent: number;
}

export type TreeStep = { kind: "move"; to: number } | { kind: "toggle" | "activate" | "stay" };

type TreeKey = Pick<KeyboardEvent, "key"> &
  Partial<Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">>;

export function treeStep(
  event: TreeKey,
  index: number,
  count: number,
  rowAt: (index: number) => TreeStepRow | null,
): TreeStep | null {
  if (event.altKey || event.ctrlKey || event.metaKey || count === 0) return null;
  const nearest = (from: number, by: 1 | -1): TreeStep => {
    for (let at = from; at >= 0 && at < count; at += by) {
      if (rowAt(at)) return at === index ? { kind: "stay" } : { kind: "move", to: at };
    }
    return { kind: "stay" };
  };
  const row = rowAt(index);
  switch (event.key) {
    case "ArrowDown":
      return nearest(index + 1, 1);
    case "ArrowUp":
      return nearest(index - 1, -1);
    case "Home":
      return nearest(0, 1);
    case "End":
      return nearest(count - 1, -1);
    case "ArrowRight":
      if (!row?.isDir) return { kind: "stay" };
      if (!row.isExpanded) return { kind: "toggle" };
      return rowAt(index + 1)?.parent === index
        ? { kind: "move", to: index + 1 }
        : { kind: "stay" };
    case "ArrowLeft":
      if (row?.isDir && row.isExpanded) return { kind: "toggle" };
      return row && row.parent >= 0 ? { kind: "move", to: row.parent } : { kind: "stay" };
    case "Enter":
    case " ":
      return { kind: row ? "activate" : "stay" };
    default:
      return null;
  }
}

export function openRowMenuByKey(
  event: TreeKey & Pick<KeyboardEvent, "preventDefault">,
  rowId: string,
): boolean {
  if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return false;
  const row = document.getElementById(rowId);
  if (!row) return false;
  event.preventDefault();
  const rect = row.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: rect.left,
      clientY: rect.bottom,
    }),
  );
  return true;
}
