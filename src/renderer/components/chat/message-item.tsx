import { Brain, GitFork } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { artifactOf } from "../../services/chat/artifact";
import { type FileLinkSource, FileLinkSourceContext } from "../../services/chat/chat-files";
import { type ItemView, sameView } from "../../services/chat/item-view";
import type {
  AssistantBlock,
  AssistantItem,
  ChatItem,
  StreamingMessage,
  ToolCall,
} from "../../services/chat/model";
import { SEND_FILES_TOOL } from "../../services/chat/panel";
import type { ToolRowStatuses } from "../../services/chat/running";
import { tallyRun } from "../../services/chat/tool-runs";
import { cn } from "../../utils/cn";
import { SaveAnswerMenu } from "../notes/save-answer-menu";
import { CopyButton } from "../ui/copy-button";
import { IconButton } from "../ui/icon-button";
import { ToggleChevron } from "../ui/toggle-chevron";
import { AnswerExtrasView } from "./answer-extras";
import { ArtifactCard } from "./artifact-card";
import { ToolThumbs } from "./chat-image";
import { ChatMarkdown } from "./chat-markdown";
import { ReceivedBubble, ShellCard, TaskEndRow, UserBubble } from "./message-bubbles";
import { MessageTime, Notice } from "./message-notices";
import { backgroundOf, type ItemContext, NO_TOOL_STATUSES } from "./message-types";
import { AnsweredQuestions, PlanOutcome, showsAsPrompt } from "./prompt-rows";
import { SentFiles } from "./sent-files";
import { ToolRow } from "./tool-row";
import { ToolRunLine } from "./tool-run-line";

interface ItemProps {
  item: ChatItem;
  ctx: ItemContext;
  view: ItemView | undefined;
}

export const Item = memo(function Item({ item, ctx, view }: ItemProps) {
  switch (item.kind) {
    case "user":
      return <UserBubble item={item} ctx={ctx} />;
    case "assistant":
      return (
        <AssistantMessage
          item={item}
          ctx={ctx}
          view={
            view ?? {
              blocks: item.blocks,
              tools: {},
              toolStatuses: NO_TOOL_STATUSES,
              earlier: new Map(),
            }
          }
        />
      );
    case "notice":
      return <Notice item={item} />;
    case "received":
      return <ReceivedBubble item={item} />;
    case "task_end":
      return <TaskEndRow item={item} ctx={ctx} />;
    case "shell":
      return <ShellCard item={item} />;
  }
}, sameItem);

function sameItem(a: ItemProps, b: ItemProps): boolean {
  return a.item === b.item && a.ctx === b.ctx && sameView(a.view, b.view);
}

function AssistantMessage({
  item,
  ctx,
  view,
}: {
  item: AssistantItem;
  ctx: ItemContext;
  view: ItemView;
}) {
  const { t } = useTranslation();
  const text = item.blocks
    .filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text)
    .join("\n\n");
  const forkable =
    ctx.actions?.canFork &&
    ctx.actions.onFork !== undefined &&
    (ctx.actions.canForkItem?.(item) ??
      (item.uuid !== undefined && item.blocks.at(-1)?.type === "text"));
  const { blocks, extras } = view;
  const source = useMemo<FileLinkSource>(() => ({ kind: "answer", itemKey: item.key }), [item.key]);
  if (blocks.length === 0 && !extras) return null;
  return (
    <FileLinkSourceContext.Provider value={source}>
      <div className="group/assistant flex flex-col">
        {blocks.map((block, i) =>
          block.type === "run" ? (
            <ToolRun
              key={`run-${runKey(block.blocks)}`}
              blocks={block.blocks}
              ctx={ctx}
              view={view}
            />
          ) : block.type === "text" ? (
            <ChatMarkdown
              // biome-ignore lint/suspicious/noArrayIndexKey: blocks are only appended
              key={i}
              text={block.text}
              workspaceId={ctx.workspaceId}
              cwd={ctx.cwd}
              rootPath={ctx.rootPath}
              shownEarlier={view.earlier.get(block)}
            />
          ) : block.type === "thinking" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: blocks are only appended
            <Thinking key={i} text={block.text} />
          ) : (
            <CallRow
              key={block.toolUseId}
              toolUseId={block.toolUseId}
              ctx={ctx}
              tools={view.tools}
              toolStatuses={view.toolStatuses}
              shownEarlier={view.earlier.get(block.toolUseId)}
            />
          ),
        )}
        {extras && (
          <AnswerExtrasView
            extras={extras}
            workspaceId={ctx.workspaceId}
            cwd={ctx.cwd}
            rootPath={ctx.rootPath}
          />
        )}
        {text && (
          <div className="mt-1 flex items-center gap-1 text-app-micro text-muted-foreground opacity-0 group-focus-within/assistant:opacity-100 group-hover/assistant:opacity-100">
            <CopyButton text={text} label={t("chat.copy")} />
            {forkable && ctx.actions && (
              <IconButton
                label={t("chat.fork.from_assistant")}
                onClick={() => ctx.actions?.onFork?.(item)}
              >
                <GitFork className="size-3.5" />
              </IconButton>
            )}
            {ctx.wholeConversation && ctx.tabId && (
              <SaveAnswerMenu claudeUuid={item.uuid} messageId={item.messageId} markdown={text} />
            )}
            <MessageTime at={item.at} />
          </div>
        )}
      </div>
    </FileLinkSourceContext.Provider>
  );
}

function runKey(blocks: AssistantBlock[]): string {
  const first = blocks.find((block) => block.type === "tool");
  return first?.type === "tool" ? first.toolUseId : "";
}

function ToolRun({
  blocks,
  ctx,
  view,
}: {
  blocks: AssistantBlock[];
  ctx: ItemContext;
  view: ItemView;
}) {
  const [open, setOpen] = useState(false);
  const { tools, toolStatuses } = view;
  const asked = view.asked;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each ask once; a call joining the run later does not open it again
  useEffect(() => {
    if (asked && blocks.some((block) => block.type === "tool" && asked.ids.has(block.toolUseId))) {
      setOpen(true);
    }
  }, [asked]);
  const calls = blocks.flatMap((block) => (block.type === "tool" ? [tools[block.toolUseId]] : []));
  const live = blocks.filter((block) => {
    if (block.type !== "tool") return false;
    const status = toolStatuses[block.toolUseId] ?? tools[block.toolUseId]?.status;
    return !status || status === "running" || status === "streaming" || status === "background";
  });
  const rows = open ? blocks : live;
  return (
    <ToolRunLine
      tally={tallyRun(calls, toolStatuses)}
      running={live.length > 0}
      open={open}
      onToggle={() => setOpen((v) => !v)}
      beside={<ToolThumbs calls={calls} />}
    >
      {rows.length > 0 &&
        rows.map((block, i) =>
          block.type === "tool" ? (
            <ToolRow
              key={block.toolUseId}
              toolUseId={block.toolUseId}
              tool={tools[block.toolUseId]}
              tools={tools}
              toolStatuses={toolStatuses}
              cwd={ctx.cwd}
              onBackground={backgroundOf(ctx.actions, block.toolUseId)}
            />
          ) : block.type === "thinking" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: a run's blocks are only appended
            <Thinking key={i} text={block.text} />
          ) : null,
        )}
    </ToolRunLine>
  );
}

function CallRow({
  toolUseId,
  ctx,
  tools,
  toolStatuses,
  shownEarlier,
}: {
  toolUseId: string;
  ctx: ItemContext;
  tools: Readonly<Record<string, ToolCall>>;
  toolStatuses: ToolRowStatuses;
  shownEarlier?: ReadonlySet<string>;
}) {
  const tool = tools[toolUseId];
  const page = artifactOf(tool, ctx.cwd);
  if (page) {
    return <ArtifactCard page={page} workspaceId={ctx.workspaceId} rootPath={ctx.rootPath} />;
  }
  if (tool?.name === SEND_FILES_TOOL && tool.status === "done") {
    return (
      <SentFiles
        tool={tool}
        workspaceId={ctx.workspaceId}
        cwd={ctx.cwd}
        shownEarlier={shownEarlier}
      />
    );
  }
  if (showsAsPrompt(tool)) {
    return tool.name === "AskUserQuestion" ? (
      <AnsweredQuestions tool={tool} />
    ) : (
      <PlanOutcome
        tool={tool}
        workspaceId={ctx.workspaceId}
        cwd={ctx.cwd}
        rootPath={ctx.rootPath}
      />
    );
  }
  return (
    <ToolRow
      toolUseId={toolUseId}
      tool={tool}
      tools={tools}
      toolStatuses={toolStatuses}
      cwd={ctx.cwd}
      onBackground={backgroundOf(ctx.actions, toolUseId)}
    />
  );
}

export function Thinking({ text, live = false }: { text: string; live?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = live ? t("chat.thinking_live") : t("chat.thinking");
  if (text.trim() === "") {
    return (
      <div className="my-1 flex items-center gap-1.5 px-1.5 py-1 text-app-ui-sm text-muted-foreground">
        <Brain className={cn("size-3.5", live && "animate-pulse")} />
        <span>{label}</span>
      </div>
    );
  }
  return (
    <div className="my-1 text-app-ui-sm text-muted-foreground">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-(--radius-control) px-1.5 py-1 hover:bg-[var(--state-hover-bg)]"
      >
        <Brain className={cn("size-3.5", live && "animate-pulse")} />
        <span>{label}</span>
        <ToggleChevron open={open} className="text-current" />
      </button>
      {open && (
        <div className="mt-1 ml-5 border-l border-border pl-3 text-app-ui-sm whitespace-pre-wrap break-words italic">
          {text}
        </div>
      )}
    </div>
  );
}

export function Streaming({
  streaming,
  ctx,
  tools,
  toolStatuses,
  shownEarlier,
}: {
  streaming: StreamingMessage;
  ctx: ItemContext;
  tools: Record<string, ToolCall>;
  toolStatuses: ToolRowStatuses;
  shownEarlier: ReadonlySet<string>;
}) {
  const blocks = Object.entries(streaming.blocks)
    .map(([index, block]) => ({ index: Number(index), block }))
    .sort((a, b) => a.index - b.index);
  const source = useMemo<FileLinkSource>(
    () => ({ kind: "streaming", messageId: streaming.messageId }),
    [streaming.messageId],
  );
  if (blocks.length === 0) return null;
  return (
    <FileLinkSourceContext.Provider value={source}>
      <div className="flex flex-col" data-testid="chat-streaming">
        {blocks.map(({ index, block }) =>
          block.type === "text" ? (
            <ChatMarkdown
              key={index}
              text={block.text}
              workspaceId={ctx.workspaceId}
              cwd={ctx.cwd}
              rootPath={ctx.rootPath}
              shownEarlier={shownEarlier}
            />
          ) : block.type === "thinking" ? (
            <Thinking key={index} text={block.text} live />
          ) : block.toolUseId ? (
            <CallRow
              key={block.toolUseId}
              toolUseId={block.toolUseId}
              ctx={ctx}
              tools={tools}
              toolStatuses={toolStatuses}
            />
          ) : null,
        )}
      </div>
    </FileLinkSourceContext.Provider>
  );
}
