import { cutText } from "../../../../shared/util/cut-text";
export interface AxNode {
  readonly nodeId: string;
  readonly ignored: boolean;
  readonly role?: { readonly value?: unknown };
  readonly name?: { readonly value?: unknown };
  readonly value?: { readonly value?: unknown };
  readonly properties?: readonly {
    readonly name: string;
    readonly value: { readonly value?: unknown };
  }[];
  readonly childIds?: readonly string[];
  readonly parentId?: string;
  readonly backendDOMNodeId?: number;
}

export interface SnapshotRef {
  readonly backendNodeId: number;
  readonly role: string;
  readonly name: string;
  readonly session?: string;
  readonly framed?: true;
}

export interface Snapshot {
  readonly text: string;
  readonly refs: ReadonlyMap<string, SnapshotRef>;
  readonly omitted: number;
}

export interface SnapshotTree {
  readonly nodes: readonly AxNode[];
  readonly session?: string;
}

export interface SnapshotRoot {
  readonly backendNodeId: number;
  readonly session?: string;
}

export interface SnapshotOptions {
  readonly maxLines: number;
  readonly within?: readonly SnapshotRoot[];
  readonly find?: string;
  readonly frames?: ReadonlyMap<string, SnapshotTree>;
}

export const FRAME_ROLES: ReadonlySet<string> = new Set(["Iframe", "IframePresentational"]);

export function frameKey(session: string | undefined, owner: number): string {
  return `${session ?? ""}/${owner}`;
}

const MAX_ENTRIES = 50_000;

const GROUPING_ROLES = new Set([
  "generic",
  "none",
  "presentation",
  "LabelText",
  "paragraph",
  "Section",
  "group",
]);

const PAGE_ROLES = new Set(["RootWebArea", "WebArea"]);

const SKIPPED_ROLES = new Set(["MenuListPopup", "InlineTextBox", "LineBreak"]);

const TEXT_ROLES = new Set(["StaticText", "text"]);

const VALUE_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider"]);

const FIELD_ROLES = new Set(["textbox", "searchbox", "spinbutton"]);

const MAX_NAME = 200;

function clean(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > MAX_NAME ? `${cutText(text, MAX_NAME - 1)}…` : text;
}

export function roleAndName(node: AxNode): { role: string; name: string } {
  return {
    role: typeof node.role?.value === "string" ? node.role.value : "",
    name: clean(node.name?.value),
  };
}

function property(node: AxNode, name: string): unknown {
  return node.properties?.find((p) => p.name === name)?.value.value;
}

function marks(node: AxNode, role: string): string {
  const out: string[] = [];
  const level = property(node, "level");
  if (typeof level === "number") out.push(`level=${level}`);
  const checked = property(node, "checked");
  if (checked === "true" || checked === true) out.push("checked");
  if (checked === "mixed") out.push("checked=mixed");
  const pressed = property(node, "pressed");
  if (pressed === "true" || pressed === true) out.push("pressed");
  if (property(node, "selected") === true) out.push("selected");
  if (property(node, "expanded") === true) out.push("expanded");
  if (property(node, "disabled") === true) out.push("disabled");
  if (property(node, "focused") === true) out.push("focused");
  if (property(node, "invalid") === "true") out.push("invalid");
  if (VALUE_ROLES.has(role)) {
    const value = clean(node.value?.value);
    if (value !== "") out.push(`value=${JSON.stringify(value)}`);
  }
  if (role === "link") {
    const url = property(node, "url");
    if (typeof url === "string" && url !== "") out.push(`url=${url}`);
  }
  return out.map((m) => ` [${m}]`).join("");
}

interface Entry {
  readonly depth: number;
  text: string;
  readonly ref: string | null;
  readonly parent: number;
}

interface Indexed {
  readonly tree: SnapshotTree;
  readonly byId: ReadonlyMap<string, AxNode>;
  readonly framed: boolean;
}

function indexed(tree: SnapshotTree, framed: boolean): Indexed {
  return { tree, byId: new Map(tree.nodes.map((n) => [n.nodeId, n])), framed };
}

function rootOf(tree: SnapshotTree): AxNode | undefined {
  return tree.nodes.find((n) => n.parentId === undefined) ?? tree.nodes[0];
}

export function buildSnapshot(main: SnapshotTree, options: SnapshotOptions): Snapshot {
  const trees = [indexed(main, false)];
  const frames = new Map<string, Indexed>();
  for (const [key, tree] of options.frames ?? []) {
    const known = indexed(tree, true);
    frames.set(key, known);
    trees.push(known);
  }
  const refs = new Map<string, SnapshotRef>();
  const entries: Entry[] = [];
  const stack: number[] = [];
  let omitted = 0;
  let textLine: { index: number; depth: number } | null = null;
  const entered = new Set<Indexed>();

  const emit = (depth: number, text: string, ref: string | null): boolean => {
    textLine = null;
    if (entries.length >= MAX_ENTRIES) {
      omitted += 1;
      return false;
    }
    stack.length = depth;
    entries.push({ depth, text, ref, parent: depth > 0 ? (stack[depth - 1] ?? -1) : -1 });
    stack[depth] = entries.length - 1;
    return true;
  };

  const emitText = (depth: number, text: string): void => {
    if (textLine && textLine.depth === depth) {
      const entry = textLine.index >= 0 ? entries[textLine.index] : undefined;
      if (entry) entry.text += ` ${text}`;
      return;
    }
    const index = emit(depth, `text: ${text}`, null) ? entries.length - 1 : -1;
    textLine = { index, depth };
  };

  const walk = (at: Indexed, node: AxNode, depth: number, parentName: string): void => {
    const children = (node.childIds ?? [])
      .map((id) => at.byId.get(id))
      .filter((n): n is AxNode => n !== undefined);
    const { role, name } = roleAndName(node);

    if (node.ignored || PAGE_ROLES.has(role) || (GROUPING_ROLES.has(role) && name === "")) {
      for (const child of children) walk(at, child, depth, parentName);
      return;
    }
    if (SKIPPED_ROLES.has(role)) return;
    if (TEXT_ROLES.has(role)) {
      if (name !== "" && name !== parentName) emitText(depth, name);
      return;
    }

    const line = role + (name === "" ? "" : ` ${JSON.stringify(name)}`) + marks(node, role);
    let ref: string | null = null;
    if (node.backendDOMNodeId !== undefined && entries.length < MAX_ENTRIES) {
      ref = `e${refs.size + 1}`;
      refs.set(ref, {
        backendNodeId: node.backendDOMNodeId,
        role,
        name,
        ...(at.tree.session === undefined ? {} : { session: at.tree.session }),
        ...(at.framed ? { framed: true } : {}),
      });
    }
    emit(depth, line, ref);
    if (FIELD_ROLES.has(role)) return;
    for (const child of children) walk(at, child, depth + 1, name);
    if (!FRAME_ROLES.has(role) || node.backendDOMNodeId === undefined) return;
    const frame = frames.get(frameKey(at.tree.session, node.backendDOMNodeId));
    const root = frame ? rootOf(frame.tree) : undefined;
    if (!frame || !root || entered.has(frame)) return;
    entered.add(frame);
    walk(frame, root, depth + 1, "");
  };

  const starts: { at: Indexed; node: AxNode }[] = [];
  if (options.within === undefined) {
    const root = rootOf(main);
    if (root) starts.push({ at: trees[0] as Indexed, node: root });
  } else {
    for (const want of options.within) {
      for (const at of trees) {
        if ((at.tree.session ?? "") !== (want.session ?? "")) continue;
        const node = at.tree.nodes.find((n) => n.backendDOMNodeId === want.backendNodeId);
        if (node) {
          starts.push({ at, node });
          break;
        }
      }
    }
  }
  for (const { at, node } of starts) {
    textLine = null;
    walk(at, node, 0, "");
  }

  let shown = entries.map((_, i) => i);
  const find = options.find?.trim().toLowerCase();
  if (find) {
    const keep = new Set<number>();
    entries.forEach((entry, i) => {
      if (!entry.text.toLowerCase().includes(find)) return;
      for (let at = i; at >= 0 && !keep.has(at); at = entries[at]?.parent ?? -1) keep.add(at);
    });
    shown = [...keep].sort((a, b) => a - b);
  }
  const printed = shown.slice(0, options.maxLines);
  omitted += shown.length - printed.length;
  const text = printed
    .map((i) => {
      const entry = entries[i] as Entry;
      const ref = entry.ref === null ? "" : ` [ref=${entry.ref}]`;
      return `${"  ".repeat(entry.depth)}- ${entry.text}${ref}`;
    })
    .join("\n");
  return { text, refs, omitted };
}
