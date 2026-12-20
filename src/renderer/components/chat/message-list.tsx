import { ChevronDown } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { RelayedMessage } from "../../../shared/chat/relay";
import { callsUnder, type ItemView, itemView } from "../../services/chat/item-view";
import {
  indexOfCall,
  shownStart,
  WINDOW_ITEMS,
  windowStart,
} from "../../services/chat/message-window";
import { type ChatItem, type ChatModel, isWaiting, type ToolCall } from "../../services/chat/model";
import { answerExtras, imagesShownEarlier } from "../../services/chat/panel";
import { followsMessage } from "../../services/chat/profile-moves";
import { withRelayed } from "../../services/chat/relayed";
import type { ToolRowStatuses } from "../../services/chat/running";
import { isOwnScroll, nearBottom, scrolledDown } from "../../services/chat/stick-to-bottom";
import { foldToolRuns } from "../../services/chat/tool-runs";
import { cn } from "../../utils/cn";
import { LinkPlacesContext, usePlacesOf } from "./chat-links";
import { Item, Streaming } from "./message-item";
import { MoveLine } from "./message-notices";
import {
  type CallReveal,
  type ItemContext,
  type MessageActions,
  NO_TOOL_STATUSES,
  type OlderMessages,
  type ShownMove,
} from "./message-types";

export type { CallReveal, MessageActions, OlderMessages, ShownMove } from "./message-types";

interface MessageListProps {
  workspaceId: string;
  tabId?: string;
  cwd: string;
  rootPath: string;
  history: ChatModel | null;
  model: ChatModel;
  toolStatuses?: ToolRowStatuses;
  empty?: React.ReactNode;
  actions?: MessageActions;
  items?: ChatItem[];
  itemsDone?: boolean;
  reveal?: CallReveal | null;
  moves?: readonly ShownMove[];
  relayed?: readonly RelayedMessage[];
  older?: OlderMessages;
  historyTruncated?: boolean;
}

interface ShownCall {
  ids: ReadonlySet<string>;
  seq: number;
}

function callChain(toolUseId: string, tools: Record<string, ToolCall>): string[] {
  const chain: string[] = [];
  for (let id: string | null | undefined = toolUseId; id && !chain.includes(id); ) {
    chain.push(id);
    id = tools[id]?.parentToolUseId;
  }
  return chain;
}

const REVEAL_FRAMES = 2;
const PIN_SETTLE_MS = 3000;

function showCallRow(view: HTMLElement, content: HTMLElement, chain: readonly string[]): boolean {
  for (const id of chain) {
    const row = content.querySelector<HTMLElement>(`[data-tool-use-id="${CSS.escape(id)}"]`);
    if (!row) continue;
    const offset = row.getBoundingClientRect().top - view.getBoundingClientRect().top;
    view.scrollTop += offset - Math.max(0, (view.clientHeight - row.offsetHeight) / 2);
    row.classList.remove("chat-call-flash");
    void row.offsetWidth;
    row.classList.add("chat-call-flash");
    row.addEventListener("animationend", () => row.classList.remove("chat-call-flash"), {
      once: true,
    });
    return true;
  }
  return false;
}

export function MessageList({
  workspaceId,
  tabId,
  cwd,
  rootPath,
  history,
  model,
  toolStatuses = NO_TOOL_STATUSES,
  empty,
  actions,
  items,
  itemsDone = false,
  reveal,
  moves,
  relayed,
  older,
  historyTruncated,
}: MessageListProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const ownTop = useRef<number | null>(null);
  const lastTop = useRef(0);
  const emptyShown = useRef(false);
  const [showJump, setShowJump] = useState(false);
  const [more, setMore] = useState(0);
  const anchor = useRef<{
    height: number;
    top: number;
    row?: HTMLElement;
    rowTop?: number;
    earlier?: { firstKey: string | undefined; loadSeen: boolean };
  } | null>(null);

  const pinned = useRef<{ row: HTMLElement; top: number; until: number } | null>(null);

  const holdPinned = useCallback(() => {
    const el = scrollRef.current;
    const pin = pinned.current;
    if (!el || !pin) return;
    if (!pin.row.isConnected || performance.now() > pin.until || stuck.current) {
      pinned.current = null;
      return;
    }
    const shift = pin.row.getBoundingClientRect().top - pin.top;
    if (Math.abs(shift) < 0.5) return;
    el.scrollTop += shift;
    ownTop.current = el.scrollTop;
    lastTop.current = el.scrollTop;
  }, []);

  const toBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    ownTop.current = el.scrollTop;
    lastTop.current = el.scrollTop;
  }, []);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const down = scrolledDown(el, lastTop.current);
    lastTop.current = el.scrollTop;
    if (emptyShown.current) {
      stuck.current = true;
      setShowJump(false);
      return;
    }
    if (isOwnScroll(el, ownTop.current)) {
      if (stuck.current) toBottom();
      return;
    }
    ownTop.current = null;
    pinned.current = null;
    if (stuck.current && down) {
      toBottom();
      return;
    }
    const atBottom = nearBottom(el);
    stuck.current = atBottom;
    setShowJump(!atBottom);
  }, [toBottom]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    const view = scrollRef.current;
    if (!content || !view) return;
    const observer = new ResizeObserver(() => {
      if (stuck.current && !emptyShown.current) toBottom();
      else holdPinned();
    });
    observer.observe(content);
    observer.observe(view);
    return () => observer.disconnect();
  }, [toBottom, holdPinned]);

  const lastUser = lastUserKey(model.items);
  useEffect(() => {
    if (!lastUser) return;
    stuck.current = true;
    toBottom();
  }, [lastUser, toBottom]);

  const historyItems = useMemo(
    () => (items ? [] : withRelayed(history?.items ?? [], relayed)),
    [items, history, relayed],
  );
  const liveItems = useMemo(
    () =>
      items ??
      withRelayed(
        model.items.filter((item) => !isWaiting(item)),
        relayed,
      ),
    [items, model.items, relayed],
  );
  const streaming = items ? null : model.streaming;
  const nothing =
    historyItems.length === 0 &&
    liveItems.length === 0 &&
    !streaming &&
    !older?.hasEarlier &&
    !historyTruncated;
  emptyShown.current = nothing && empty !== undefined;
  const tools = useMemo(
    () => (history ? { ...history.tools, ...model.tools } : model.tools),
    [history, model.tools],
  );
  const turnDone = items ? itemsDone : !model.running && !streaming;
  const extras = useMemo(
    () => answerExtras(items ?? [...(history?.items ?? []), ...model.items], tools, cwd, turnDone),
    [items, history, model.items, tools, cwd, turnDone],
  );
  const shownItems = useMemo(() => [...historyItems, ...liveItems], [historyItems, liveItems]);
  const heldStart = useRef(0);
  const size = WINDOW_ITEMS + more;
  const start = shownStart({
    fresh: windowStart(shownItems, size),
    held: heldStart.current,
    stuck: stuck.current,
    total: shownItems.length,
    size,
  });
  heldStart.current = start;
  const windowItems = useMemo(() => shownItems.slice(start), [shownItems, start]);
  const shown = useMemo(() => foldToolRuns(windowItems, tools), [windowItems, tools]);
  const movesAfter = useMemo(() => {
    const after = new Map<ChatItem, ShownMove[]>();
    if (items || !moves) return after;
    for (const move of moves) {
      const item = shownItems.findLast((i) => followsMessage(i, move.after));
      if (item) after.set(item, [...(after.get(item) ?? []), move]);
    }
    return after;
  }, [items, moves, shownItems]);
  const earlier = useMemo(
    () => imagesShownEarlier(windowItems, tools, cwd),
    [windowItems, tools, cwd],
  );
  const latestTools = useRef(tools);
  latestTools.current = tools;
  const placesOf = usePlacesOf(tools);
  const shownCall = useMemo<ShownCall | undefined>(
    () =>
      reveal
        ? { ids: new Set(callChain(reveal.toolUseId, latestTools.current)), seq: reveal.seq }
        : undefined,
    [reveal],
  );
  const latestItems = useRef(shownItems);
  latestItems.current = shownItems;
  const latestStart = useRef(start);
  latestStart.current = start;
  useEffect(() => {
    if (!shownCall) return;
    let frames = REVEAL_FRAMES;
    const index = indexOfCall(latestItems.current, shownCall.ids);
    if (index >= 0 && index < latestStart.current) {
      stuck.current = false;
      setMore((m) => Math.max(m, latestItems.current.length - index - WINDOW_ITEMS));
      frames += REVEAL_FRAMES;
    }
    let frame = 0;
    const look = () => {
      if (frames-- > 0) {
        frame = requestAnimationFrame(look);
        return;
      }
      const view = scrollRef.current;
      const content = contentRef.current;
      if (!view || !content) return;
      stuck.current = false;
      showCallRow(view, content, [...shownCall.ids]);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [shownCall]);
  const unread = older?.count ?? 0;
  const showEarlier = useCallback(() => {
    const el = scrollRef.current;
    if (el) {
      const top = el.getBoundingClientRect().top;
      const row = Array.from(
        contentRef.current?.querySelectorAll<HTMLElement>("[data-chat-row]") ?? [],
      )
        .map((wrapper) => wrapper.firstElementChild)
        .find(
          (node): node is HTMLElement =>
            node instanceof HTMLElement && node.getBoundingClientRect().bottom > top,
        );
      anchor.current = {
        height: el.scrollHeight,
        top: el.scrollTop,
        row,
        rowTop: row?.getBoundingClientRect().top,
        earlier:
          start === 0 && older?.hasEarlier
            ? { firstKey: shownItems[0]?.key, loadSeen: false }
            : undefined,
      };
    }
    stuck.current = false;
    if (start > 0) setMore((m) => m + WINDOW_ITEMS);
    else older?.load();
  }, [start, older, shownItems]);
  const wasUnread = useRef(unread);
  useLayoutEffect(() => {
    const count = wasUnread.current - unread;
    wasUnread.current = unread;
    if (count > 0) setMore((m) => m + count);
  }, [unread]);
  const historyRead = useRef(false);
  useLayoutEffect(() => {
    const earlier = anchor.current?.earlier;
    if (!earlier) return;
    if (older?.loading) {
      earlier.loadSeen = true;
      return;
    }
    const added =
      earlier.firstKey === undefined
        ? shownItems.length
        : shownItems.findIndex((item) => item.key === earlier.firstKey);
    if (added > 0) {
      historyRead.current = true;
      setMore((m) => m + added);
    } else if (earlier.loadSeen) {
      anchor.current = null;
    }
  }, [shownItems, older?.loading]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const was = anchor.current;
    if (!el || !was || more === 0 || (was.earlier !== undefined && !historyRead.current)) return;
    anchor.current = null;
    historyRead.current = false;
    el.scrollTop =
      was.row?.isConnected && was.rowTop !== undefined
        ? el.scrollTop + was.row.getBoundingClientRect().top - was.rowTop
        : was.top + (el.scrollHeight - was.height);
    ownTop.current = el.scrollTop;
    lastTop.current = el.scrollTop;
    pinned.current =
      was.row?.isConnected && was.rowTop !== undefined
        ? { row: was.row, top: was.rowTop, until: performance.now() + PIN_SETTLE_MS }
        : null;
  }, [more]);

  const wholeConversation = items === undefined;
  const ctx = useMemo<ItemContext>(
    () => ({ workspaceId, tabId, cwd, rootPath, actions, wholeConversation }),
    [workspaceId, tabId, cwd, rootPath, actions, wholeConversation],
  );
  const under = useMemo(() => callsUnder(tools), [tools]);
  const views = useMemo(() => {
    const sources = {
      tools,
      toolStatuses,
      callsUnder: under,
      shown,
      extras,
      earlier,
      asked: shownCall,
    };
    const out = new Map<ChatItem, ItemView>();
    for (const item of windowItems) {
      const view = itemView(item, sources);
      if (view) out.set(item, view);
    }
    return out;
  }, [windowItems, tools, toolStatuses, under, shown, extras, earlier, shownCall]);

  const list = (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="app-scrollbar absolute inset-0 overflow-y-auto"
        data-testid="chat-messages"
      >
        <div
          ref={contentRef}
          className={cn(
            "mx-auto flex max-w-[860px] flex-col gap-3 px-4 py-4",
            nothing && empty ? "min-h-full" : undefined,
          )}
        >
          {nothing && empty}
          {historyTruncated && start + unread === 0 && !older?.hasEarlier && (
            <p className="text-center text-app-micro text-muted-foreground">
              {t("chat.history_truncated")}
            </p>
          )}
          {(start + unread > 0 || older?.hasEarlier) && (
            <button
              type="button"
              onClick={showEarlier}
              disabled={start === 0 && older?.loading}
              className="self-center rounded-(--radius-control) border border-border px-3 py-1 text-app-micro text-muted-foreground hover:text-foreground disabled:opacity-40"
            >
              {older?.hasEarlier
                ? t("chat.show_earlier_unknown")
                : t("chat.show_earlier", { count: start + unread })}
            </button>
          )}
          {historyItems.slice(Math.min(start, historyItems.length)).map((item) => (
            <Fragment key={`h-${item.key}`}>
              <div className="contents" data-chat-row>
                <Item item={item} ctx={ctx} view={views.get(item)} />
              </div>
              {movesAfter.get(item)?.map((move) => (
                <MoveLine key={`m-${move.at}`} move={move} />
              ))}
            </Fragment>
          ))}
          {liveItems.slice(Math.max(0, start - historyItems.length)).map((item) => (
            <Fragment key={item.key}>
              <div className="contents" data-chat-row>
                <Item item={item} ctx={ctx} view={views.get(item)} />
              </div>
              {movesAfter.get(item)?.map((move) => (
                <MoveLine key={`m-${move.at}`} move={move} />
              ))}
            </Fragment>
          ))}
          {streaming && (
            <Streaming
              streaming={streaming}
              ctx={ctx}
              tools={tools}
              toolStatuses={toolStatuses}
              shownEarlier={earlier.inLastTurn}
            />
          )}
        </div>
      </div>
      {showJump && (
        <button
          type="button"
          onClick={() => {
            stuck.current = true;
            toBottom();
          }}
          title={t("chat.jump_to_bottom")}
          aria-label={t("chat.jump_to_bottom")}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-border bg-popover p-1.5 text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className="size-4" />
        </button>
      )}
    </div>
  );
  return <LinkPlacesContext.Provider value={placesOf}>{list}</LinkPlacesContext.Provider>;
}

function lastUserKey(items: ChatItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === "user") return items[i].key;
  }
  return undefined;
}
