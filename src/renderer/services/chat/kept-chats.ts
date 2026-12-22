import i18next from "i18next";
import { z } from "zod";
import type { RelaySender } from "../../../shared/chat/relay";
import type { ComposerContents, LocalDraft } from "../../components/chat/composer-draft";
import { type KeptWork, keptWork } from "../kept-work";
import { isWaiting } from "./model";
import { type ChatTabState, useChatStore } from "./store";
import { holdUnread } from "./tab-core";
import type { QueuedMessage } from "./transport/queue";

const MAX_KEPT_FILE_BYTES = 20 * 1024 * 1024;

const QueueSchema = z.array(
  z.looseObject({
    id: z.string(),
    text: z.string(),
    images: z.array(z.unknown()),
    status: z.string().optional(),
  }),
);

const DraftSchema = z.looseObject({
  text: z.string(),
  images: z.array(z.unknown()),
  files: z.array(z.looseObject({ file: z.instanceof(File) })),
  notes: z.array(z.looseObject({ noteId: z.string(), title: z.string() })).optional(),
});

type Contents = ComposerContents & Partial<Pick<LocalDraft, "notes">>;

export function draftFrom(value: unknown): Contents | undefined {
  const parsed = DraftSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const draft = parsed.data as unknown as Contents;
  return { ...draft, files: draft.files.map((file, i) => ({ ...file, id: -1 - i })) };
}

export function draftToKeep(draft: Contents): Contents | undefined {
  const files = draft.files.filter(({ file }) => file.size <= MAX_KEPT_FILE_BYTES);
  const empty = !draft.text.trim() && !draft.images.length && !files.length && !draft.notes?.length;
  return empty ? undefined : { ...draft, files };
}

function restoredQueue(value: unknown): QueuedMessage[] {
  const parsed = QueueSchema.safeParse(value);
  if (!parsed.success) return [];
  return (parsed.data as unknown as QueuedMessage[]).map(({ afterTool: _at, ...item }) => {
    if (item.status === "failed" || item.status === "unconfirmed") return item;
    return {
      ...item,
      status: item.status === "sending" ? "unconfirmed" : "failed",
      error: i18next.t("common:chat.queue.restarted"),
    };
  });
}

function queueToKeep(tab: ChatTabState, senderOf: (id: string) => RelaySender | undefined) {
  const queued = new Set(tab.queue);
  return holdUnread(tab, senderOf).queue.map((item) =>
    queued.has(item) ? item : { ...item, status: "sending" as const },
  );
}

export function keepChats(
  tabExists: (key: string) => boolean,
  work: KeptWork = keptWork,
  senderOf: (key: string, id: string) => RelaySender | undefined = () => undefined,
) {
  for (const [key, value] of work.all("queue")) {
    const queue = tabExists(key) ? restoredQueue(value) : [];
    if (queue.length === 0) work.forget("queue", key);
    else
      useChatStore
        .getState()
        .update(key, (prev) => ({ ...prev, queue: [...queue, ...prev.queue] }));
  }
  for (const [key] of work.all("draft")) if (!tabExists(key)) work.forget("draft", key);

  return useChatStore.subscribe(({ tabs }, { tabs: before }) => {
    if (tabs === before) return;
    for (const key of Object.keys(tabs)) {
      const tab = tabs[key];
      const previous = before[key];
      if (!tab || (tab.queue === previous?.queue && tab.model.items === previous.model.items))
        continue;
      if (tab.queue.length > 0 || tab.model.items.some(isWaiting))
        work.keep("queue", key, () => queueToKeep(tab, (id) => senderOf(key, id)));
      else work.forget("queue", key);
    }
    for (const key of Object.keys(before)) {
      if (key in tabs) continue;
      work.forget("queue", key);
      work.forget("draft", key);
    }
  });
}
