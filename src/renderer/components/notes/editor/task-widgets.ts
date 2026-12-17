import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { taskSource } from "../../../../shared/notes/line-report";
import { quotedSummaryOrigin } from "../../../../shared/notes/summary";

export interface TaskWidget {
  dom: HTMLElement;
  quote?: boolean;
  linkId?: string;
  origin?: string;
  speaker: string;
  at?: number;
  taskPos(): number | undefined;
}

interface ChecklistWidget {
  dom: HTMLElement;
  listPos(): number | undefined;
}

const widgets = new WeakMap<Element, TaskWidget>();
const checklists = new WeakMap<Element, ChecklistWidget>();
const key = new PluginKey<DecorationSet>("noteTasks");
const selector = "[data-note-task-widget]";
let widgetId = 0;
const listeners = new Set<() => void>();
let notifying = false;

export function onWidgetsCreated(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function created() {
  if (notifying) return;
  notifying = true;
  queueMicrotask(() => {
    notifying = false;
    for (const listener of listeners) listener();
  });
}

export function taskWidgets(view: EditorView): TaskWidget[] {
  return Array.from(view.dom.querySelectorAll(selector)).flatMap((dom) => {
    const widget = widgets.get(dom);
    return widget ? [widget] : [];
  });
}

export function checklistWidgets(view: EditorView): ChecklistWidget[] {
  return Array.from(view.dom.querySelectorAll("[data-note-checklist]")).flatMap((dom) => {
    const widget = checklists.get(dom);
    return widget ? [widget] : [];
  });
}

function quoteWidget(
  previous: DecorationSet,
  end: number,
  origin: string,
  source: { speaker: string; at?: number },
): Decoration {
  const attrs = JSON.stringify(["quote", origin, source.speaker, source.at]);
  const old = previous.find(end, end, (spec) => spec.attrs === attrs)[0];
  if (old) return old;
  return Decoration.widget(
    end,
    () => {
      const dom = document.createElement("span");
      dom.dataset.noteTaskWidget = String(++widgetId);
      widgets.set(dom, { dom, quote: true, origin, ...source, taskPos: () => undefined });
      created();
      return dom;
    },
    { attrs, side: 1, stopEvent: () => true, ignoreSelection: true },
  );
}

function decorations(doc: ProseMirrorNode, previous = DecorationSet.empty): DecorationSet {
  const result: Decoration[] = [];
  doc.descendants((node, pos, parent) => {
    if (
      node.type.name === "listItem" &&
      node.firstChild?.type.name === "paragraph" &&
      typeof parent?.attrs.nexusOrigin === "string" &&
      parent.attrs.nexusOrigin.startsWith("summary:")
    ) {
      const source = taskSource(node.attrs);
      if (source.at !== undefined)
        result.push(
          quoteWidget(previous, pos + node.firstChild.nodeSize, parent.attrs.nexusOrigin, source),
        );
      return;
    }
    if (node.type.name === "taskList") {
      const old = previous.find(pos, pos, (spec) => spec.checklist === true)[0];
      result.push(
        old ??
          Decoration.widget(
            pos,
            (_view, listPos) => {
              const dom = document.createElement("div");
              dom.dataset.noteChecklist = String(++widgetId);
              checklists.set(dom, { dom, listPos });
              created();
              return dom;
            },
            { checklist: true, side: 1, stopEvent: () => true, ignoreSelection: true },
          ),
      );
    }
    if (
      node.type.name === "paragraph" &&
      typeof node.attrs.nexusOrigin === "string" &&
      node.attrs.nexusOrigin.startsWith("report:")
    ) {
      result.push(Decoration.node(pos, pos + node.nodeSize, { class: "note-task-report" }));
    }
    if (node.type.name === "blockquote" && node.firstChild?.type.name === "paragraph") {
      const origin = quotedSummaryOrigin(node.attrs.nexusOrigin);
      const source = taskSource(node.attrs);
      if (!origin || source.at === undefined) return;
      result.push(quoteWidget(previous, pos + node.firstChild.nodeSize, origin, source));
      return;
    }
    if (node.type.name !== "taskItem" || node.firstChild?.type.name !== "paragraph") return;
    const { nexusLink } = node.attrs;
    let { nexusOrigin } = node.attrs;
    if (!nexusOrigin && node.attrs.nexusAt !== null) {
      const $pos = doc.resolve(pos);
      for (let depth = $pos.depth; depth > 0; depth--) {
        const origin = $pos.node(depth).attrs.nexusOrigin;
        if (typeof origin === "string" && origin.startsWith("summary:")) {
          nexusOrigin = origin;
          break;
        }
      }
    }
    const linkId = typeof nexusLink === "string" ? nexusLink : undefined;
    const origin = typeof nexusOrigin === "string" ? nexusOrigin : undefined;
    const source = taskSource(node.attrs);
    if (
      !linkId &&
      !source.speaker &&
      source.at === undefined &&
      !node.firstChild.textContent.trim()
    )
      return;
    const end = pos + node.firstChild.nodeSize;
    const attrs = JSON.stringify([linkId, origin, source.speaker, source.at]);
    const old = previous.find(end, end, (spec) => spec.attrs === attrs)[0];
    if (old) {
      result.push(old);
      return;
    }
    result.push(
      Decoration.widget(
        end,
        (view, getPos) => {
          const dom = document.createElement("span");
          dom.dataset.noteTaskWidget = String(++widgetId);
          widgets.set(dom, {
            dom,
            linkId,
            origin,
            ...source,
            taskPos: () => {
              const at = getPos();
              if (at === undefined) return;
              const $at = view.state.doc.resolve(at);
              if ($at.depth >= 2 && $at.node(-1).type.name === "taskItem") return $at.before(-1);
            },
          });
          created();
          return dom;
        },
        { attrs, side: 1, stopEvent: () => true, ignoreSelection: true },
      ),
    );
  });
  return DecorationSet.create(doc, result);
}

export const NoteTaskWidgets = Extension.create({
  name: "noteTaskWidgets",
  addProseMirrorPlugins: () => [
    new Plugin({
      key,
      state: {
        init: (_, state) => decorations(state.doc),
        apply: (tr, previous) =>
          tr.docChanged ? decorations(tr.doc, previous.map(tr.mapping, tr.doc)) : previous,
      },
      props: {
        decorations: (state) => key.getState(state),
      },
    }),
  ],
});
