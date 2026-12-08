import { FilePlus, FileText, Globe, Square, SquareCheck, SquareDot } from "lucide-react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { ChatPanel, ViewResult } from "../../../../packages/remote-protocol/src/view";
import { peerOf } from "../../../shared/fs/peer-url";
import { shownPath } from "../../../shared/fs/relative-path";
import { artifactsOf } from "../../services/chat/artifact";
import { type LinkedFile, useChatFiles, useLinkRun } from "../../services/chat/chat-files";
import { useFoundFiles } from "../../services/chat/file-presence";
import { linkPlaceIndex, linkPlaces } from "../../services/chat/link-places";
import { grantsOf, linkKey, pathInRoot, useLinksFound } from "../../services/chat/linked-files";
import { fileKind } from "../../services/chat/links";
import type { ChatItem, ToolCall } from "../../services/chat/model";
import {
  type ChangedFile,
  changedFilesOf,
  distinctResults,
  type ResultEntry,
  resultHref,
  resultSource,
  resultsOf,
} from "../../services/chat/panel";
import { givenResultsOf } from "../../services/remote/chat-results";
import { cn } from "../../utils/cn";
import { useWorkspaceFile } from "../editor/preview/use-workspace-file";
import { ArtifactRow } from "./artifact-card";
import { LinkMenu, useChatLinks } from "./chat-links";
import { FileKindIcon } from "./file-kind-icon";
import { FirstFew, Row, Section } from "./panel-section";

export function PanelChanged({
  panel,
  tools,
  cwd,
  workspaceId,
  reveal,
  onRevealed,
}: {
  panel: ChatPanel | undefined;
  tools: Record<string, ToolCall>;
  cwd: string;
  workspaceId: string;
  reveal?: number;
  onRevealed?: (seq: number) => void;
}) {
  const { t } = useTranslation();
  const links = useChatLinks();
  const changed = panel?.changedFiles ?? [];
  const peer = peerOf(workspaceId);
  const changesByPath = useMemo(
    () => new Map(changedFilesOf(tools).map((file) => [file.path, file])),
    [tools],
  );
  return (
    <Section
      title={t("chat.panel.changed.title")}
      count={changed.length}
      empty={changed.length === 0}
      folded
      reveal={reveal}
      onRevealed={onRevealed}
    >
      {changed.map((file) => {
        const change = changesByPath.get(file.path);
        return (
          <ChangedRow
            key={file.path}
            file={{
              path: file.path,
              rawPath: peer ? file.rawPath : change?.rawPath,
              added: file.added ?? 0,
              removed: file.removed ?? 0,
              created: file.created ?? change?.created ?? false,
              toolUseIds: [],
            }}
            cwd={cwd}
            {...(links ? { onOpen: () => links.openChange(file.path) } : {})}
          />
        );
      })}
    </Section>
  );
}

export function TodosSection({
  todos,
}: {
  todos: readonly { id?: string; content: string; status: string }[];
}) {
  const { t } = useTranslation();
  const done = todos.filter((todo) => todo.status === "completed").length;
  return (
    <Section
      title={t("chat.panel.todos.title")}
      count={todos.length > 0 ? `${done}/${todos.length}` : 0}
      empty={todos.length === 0}
    >
      {todos.map((todo, i) => (
        <Row key={todo.id ?? i}>
          {todo.status === "completed" ? (
            <SquareCheck
              aria-label={t("chat.panel.todos.completed")}
              className="size-3.5 shrink-0 text-[var(--state-success-fg)]"
            />
          ) : todo.status === "in_progress" ? (
            <SquareDot
              aria-label={t("chat.panel.todos.in_progress")}
              className="size-3.5 shrink-0 text-[var(--tab-claude-running-fg)]"
            />
          ) : (
            <Square
              aria-label={t("chat.panel.todos.pending")}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          )}
          <span
            className={cn(
              "min-w-0 flex-1 break-words",
              todo.status === "completed" && "text-muted-foreground line-through",
              todo.status === "in_progress" && "font-medium text-foreground",
            )}
          >
            {todo.content}
          </span>
        </Row>
      ))}
    </Section>
  );
}

export function ResultsSection({
  items,
  tools,
  given,
  cwd,
  workspaceId,
  rootPath,
}: {
  items: ChatItem[];
  tools: Record<string, ToolCall>;
  given?: readonly ViewResult[];
  cwd: string;
  workspaceId: string;
  rootPath: string;
}) {
  const { t } = useTranslation();
  const sent = useMemo(() => (given ? givenResultsOf(given) : null), [given]);
  const named = useMemo(
    () => (sent ? [...sent.made].reverse() : resultsOf(items, tools, cwd)),
    [sent, items, tools, cwd],
  );
  const grants = grantsOf(useChatFiles());
  const inRun = useLinkRun();
  const viaHost = useMemo(() => {
    const out = new Map<string, LinkedFile>();
    if (!grants) return out;
    for (const result of named) {
      const source = result.kind === "file" ? resultSource(result) : undefined;
      if (source && pathInRoot(result.target, cwd, rootPath) === null) {
        out.set(result.target, inRun({ href: resultHref(result), source }));
      }
    }
    return out;
  }, [grants, named, cwd, rootPath, inRun]);
  const asked = useMemo(() => (grants ? [...viaHost.values()] : null), [grants, viaHost]);
  const resolved = useLinksFound(asked);
  const filePlaces = useMemo(() => {
    const index = linkPlaceIndex(tools, cwd);
    const places = new Map<string, string[]>();
    for (const result of named) {
      if (result.kind !== "file" || viaHost.has(result.target)) continue;
      const paths = linkPlaces(result.target, index).map((place) => place.path);
      if (paths.length > 0) places.set(result.target, paths);
    }
    return places;
  }, [named, tools, cwd, viaHost]);
  const lookedUp = useMemo(() => [...new Set([...filePlaces.values()].flat())], [filePlaces]);
  const toolsDone = useMemo(
    () =>
      Object.values(tools).filter((t) => t.status !== "running" && t.status !== "streaming").length,
    [tools],
  );
  const found = useFoundFiles(workspaceId, rootPath, lookedUp, toolsDone);
  const { filePaths, bare, unread } = useMemo(() => {
    const paths = new Map<string, string>();
    const bare = new Set<string>();
    const unread = new Set<string>();
    for (const [target, places] of filePlaces) {
      const path = places.find((place) => found.has(place));
      if (path) paths.set(target, path);
    }
    for (const [target, link] of viaHost) {
      const state = resolved?.get(linkKey(link));
      if (state === undefined || state === null) continue;
      if (state !== "failed" && "path" in state) {
        paths.set(target, state.path);
        if (!state.readable) bare.add(target);
      } else {
        paths.set(target, target);
        bare.add(target);
        if (state === "failed") unread.add(target);
      }
    }
    return { filePaths: paths, bare, unread };
  }, [filePlaces, found, viaHost, resolved]);
  const results = useMemo(
    () =>
      distinctResults(
        named.filter((result) => result.kind !== "file" || filePaths.has(result.target)),
        cwd,
        (target) => filePaths.get(target) ?? null,
      ),
    [named, filePaths, cwd],
  );
  const artifacts = useMemo(
    () => sent?.pages ?? artifactsOf(tools, cwd).reverse(),
    [sent, tools, cwd],
  );
  const made = useMemo(() => {
    const pages = new Set(artifacts.flatMap((page) => (page.url ? [page.url] : [])));
    return results
      .filter((result) => !(result.kind === "url" && pages.has(result.target)))
      .reverse();
  }, [artifacts, results]);
  const links = useChatLinks();
  const open = (target: string, kind: ResultEntry["kind"]) => {
    const link = viaHost.get(target);
    if (kind === "file") links?.openFile(target, link ? { link } : undefined);
    else links?.openUrl(target);
  };
  return (
    <Section
      title={t("chat.panel.results.title")}
      count={made.length + artifacts.length}
      empty={made.length + artifacts.length === 0}
    >
      <FirstFew>
        {[
          ...artifacts.map((page) => (
            <ArtifactRow
              key={page.url ?? page.file}
              page={page}
              workspaceId={workspaceId}
              rootPath={rootPath}
            />
          )),
          ...made.map((result) => (
            <ResultRow
              key={result.target}
              result={result}
              path={filePaths.get(result.target) ?? null}
              link={viaHost.get(result.target)}
              bare={bare.has(result.target)}
              unread={unread.has(result.target)}
              cwd={cwd}
              workspaceId={workspaceId}
              onOpen={() => open(result.target, result.kind)}
            />
          )),
        ]}
      </FirstFew>
    </Section>
  );
}

function ResultRow({
  result,
  path,
  link,
  bare = false,
  unread = false,
  cwd,
  workspaceId,
  onOpen,
}: {
  result: ResultEntry;
  path: string | null;
  link?: LinkedFile;
  bare?: boolean;
  unread?: boolean;
  cwd: string;
  workspaceId: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const label = path ? shownPath(path, cwd) : result.target;
  const [hover, setHover] = useState<DOMRect | null>(null);
  const image = path !== null && !bare && fileKind(path) === "image";
  return (
    <>
      <LinkMenu target={path ?? result.target} href={result.target} kind={result.kind} link={link}>
        <button
          type="button"
          onClick={onOpen}
          onMouseEnter={
            image ? (event) => setHover(event.currentTarget.getBoundingClientRect()) : undefined
          }
          onMouseLeave={image ? () => setHover(null) : undefined}
          title={path ?? result.target}
          className="flex min-h-6 min-w-0 items-center gap-2 rounded-(--radius-control) px-1 text-left text-app-ui-sm hover:bg-[var(--state-hover-bg)]"
        >
          {result.kind === "url" ? (
            <Globe className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <FileKindIcon
              path={path ?? result.target}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          )}
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {unread && (
            <span className="shrink-0 text-app-micro text-muted-foreground">
              {t("chat.links.load_failed")}
            </span>
          )}
          {result.created && (
            <span className="shrink-0 text-app-micro text-muted-foreground">
              {t("chat.panel.results.created")}
            </span>
          )}
        </button>
      </LinkMenu>
      {hover && path && <Thumbnail workspaceId={workspaceId} path={path} near={hover} />}
    </>
  );
}

const THUMB_PX = 192;

function Thumbnail({
  workspaceId,
  path,
  near,
}: {
  workspaceId: string;
  path: string;
  near: DOMRect;
}) {
  const file = useWorkspaceFile(workspaceId, path);
  if (file.kind !== "inside") return null;
  const top = Math.max(
    8,
    Math.min(near.top - THUMB_PX / 2 + near.height / 2, window.innerHeight - THUMB_PX - 8),
  );
  return createPortal(
    <div
      className="pointer-events-none fixed z-(--layer-floating) rounded-(--radius-raised) border border-border bg-popover p-1"
      style={{ top, right: window.innerWidth - near.left + 8 }}
    >
      <img
        src={file.url}
        alt=""
        className="block object-contain"
        style={{ maxWidth: THUMB_PX, maxHeight: THUMB_PX }}
      />
    </div>,
    document.body,
  );
}

export function ChangedRow({
  file,
  cwd,
  onOpen,
}: {
  file: ChangedFile;
  cwd: string;
  onOpen?: () => void;
}) {
  const Tag = onOpen ? "button" : "div";
  return (
    <Tag
      {...(onOpen ? { type: "button" as const, onClick: onOpen } : {})}
      title={file.path}
      className={cn(
        "flex min-h-6 min-w-0 items-center gap-2 rounded-(--radius-control) px-1 text-left text-app-ui-sm",
        onOpen && "hover:bg-[var(--state-hover-bg)]",
      )}
    >
      {file.created ? (
        <FilePlus className="size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <FileText className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 flex-1 truncate font-mono text-app-micro">
        {shownPath(file.rawPath ?? file.path, cwd)}
      </span>
      <span className="shrink-0 text-app-micro tabular-nums text-[var(--git-status-added-fg)]">
        +{file.added}
      </span>
      <span className="shrink-0 text-app-micro tabular-nums text-[var(--git-status-deleted-fg)]">
        −{file.removed}
      </span>
    </Tag>
  );
}
