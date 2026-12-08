import i18next from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AgentSession } from "@/services/agent-sessions/model";
import { type Agents, workspaceColor } from "@/services/agent-view/agents";
import { parseSessionKey } from "@/services/agent-view/layout";
import { focusPanelTab } from "@/services/agent-view/show";
import { remoteTitle } from "@/services/remote/display-name";
import { useAgentViewStore } from "@/state/stores/agent-view";
import { useRemoteTarget } from "@/state/stores/remote-view";
import { type EditorTab, useTabsStore } from "@/state/stores/tabs";
import { rootWorkspaceId, useWorkspace, useWorkspacesStore } from "@/state/stores/workspaces";
import { copyTextViaIpc } from "@/utils/clipboard";
import { cn } from "@/utils/cn";
import { beginDragInFlight } from "@/utils/drag-in-flight";
import { basename } from "@/utils/path";
import { toSlashPath } from "../../../shared/fs/drive-path";
import { parseRemoteFileKey } from "../../../shared/fs/remote-file-key";
import { StateGlyph, stateLabel } from "../agent-list/session-status";
import { AgentMark } from "../agent-list/status-view";
import { FileIcon } from "../files/file-tree/file-icon";
import type { MenuItemSpec } from "../ui/context-menu";
import { TabIcon } from "../workspace/tabs/tab-icons";
import { TabItem, useTabDirty } from "../workspace/tabs/tab-item";
import { setAgentDrag } from "./drag";
import { DeviceChip, RemoteTabLabel } from "./remote-session-row";

export function WorkspaceChip({
  workspaceId,
  className,
}: {
  workspaceId: string;
  className?: string;
}) {
  const name = useWorkspace(workspaceId, (w) => w?.name);
  const rootId = useWorkspacesStore((s) => rootWorkspaceId(s.workspaces, workspaceId));
  const color = useWorkspace(rootId, (w) => w?.color);
  return (
    <span
      className={cn(
        "flex max-w-24 min-w-0 items-center gap-1 overflow-hidden rounded-full border border-border px-1.5 text-app-micro whitespace-nowrap text-muted-foreground",
        className,
      )}
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ background: workspaceColor(rootId, color) }}
      />
      <span className="truncate">{name}</span>
    </span>
  );
}

function useLocalTabInfo(key: string, agents: Agents) {
  const ref = parseSessionKey(key);
  const tab = useTabsStore((s) => (ref ? s.byWorkspace[ref.workspaceId]?.[ref.tabId] : undefined));
  const workspaceName = useWorkspace(ref?.workspaceId, (w) => w?.name);
  if (!ref || !tab) return null;
  if (tab.type === "editor") return { kind: "file" as const, ref, tab };
  if (tab.type !== "claude" && tab.type !== "codex" && tab.type !== "terminal") return null;
  const session = agents.byKey.get(key)?.session;
  const mark: AgentSession = session ?? {
    key,
    workspaceId: ref.workspaceId,
    tabId: ref.tabId,
    title: tab.title,
    kind: tab.type,
    agent: undefined,
    state: "idle",
    phase: "idle",
    estimated: false,
    since: undefined,
    message: undefined,
    prompt: undefined,
  };
  return {
    kind: "agent" as const,
    ref,
    session,
    mark,
    title: session?.title ?? tab.title,
    workspaceName,
  };
}

export function AgentTabLabel({
  sessionKey,
  agents,
  showWorkspace,
}: {
  sessionKey: string;
  agents: Agents;
  showWorkspace: boolean;
}) {
  const info = useLocalTabInfo(sessionKey, agents);
  if (!info) return null;
  if (info.kind === "file") return <EditorTabLabel tab={info.tab} showWorkspace={showWorkspace} />;
  const { ref, session, mark, title } = info;
  return (
    <>
      {showWorkspace && <WorkspaceChip workspaceId={ref.workspaceId} />}
      <AgentMark session={mark} />
      <span className="min-w-0 truncate">{title}</span>
      {session && session.phase !== "idle" && (
        <span role="img" aria-label={stateLabel(session)} className="inline-flex shrink-0">
          <StateGlyph state={session.state} />
        </span>
      )}
    </>
  );
}

function EditorTabLabel({ tab, showWorkspace }: { tab: EditorTab; showWorkspace: boolean }) {
  const dirty = useTabDirty(tab);
  return (
    <>
      {showWorkspace && <WorkspaceChip workspaceId={tab.props.workspaceId} />}
      <TabIcon tab={tab} />
      <span className="min-w-0 truncate">{basename(tab.props.filePath)}</span>
      {dirty && (
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-[var(--tab-modified-dot)]" />
      )}
    </>
  );
}

export function AgentTab({
  sessionKey: key,
  agents,
  showWorkspace,
  menu,
  onRemove,
}: {
  sessionKey: string;
  agents: Agents;
  showWorkspace: boolean;
  menu: PanelTabMenu;
  onRemove: () => void;
}) {
  const info = useLocalTabInfo(key, agents);
  if (!info) return null;
  const title =
    info.kind === "file"
      ? info.tab.props.filePath
      : info.workspaceName
        ? `${info.title} · ${info.workspaceName}`
        : info.title;
  return (
    <PanelTab
      sessionKey={key}
      title={title}
      file={info.kind === "file"}
      menu={menu}
      onRemove={onRemove}
    >
      <AgentTabLabel sessionKey={key} agents={agents} showWorkspace={showWorkspace} />
    </PanelTab>
  );
}

export function RemoteFileTabFace({ fileKey }: { fileKey: string }) {
  const name = useAgentViewStore((s) => s.remoteFiles.get(fileKey)?.deviceName);
  const file = parseRemoteFileKey(fileKey);
  if (!file || name === undefined) return null;
  const title = basename(toSlashPath(file.path));
  return (
    <>
      <DeviceChip name={name} />
      <FileIcon kind="file" name={title} size="sm" tone="muted" className="shrink-0" />
      <span className="min-w-0 truncate">{title}</span>
    </>
  );
}

export function RemoteFileTab({
  fileKey,
  menu,
  onRemove,
}: {
  fileKey: string;
  menu: PanelTabMenu;
  onRemove: () => void;
}) {
  const file = parseRemoteFileKey(fileKey);
  if (!file) return null;
  return (
    <PanelTab sessionKey={fileKey} title={file.path} file menu={menu} onRemove={onRemove}>
      <RemoteFileTabFace fileKey={fileKey} />
    </PanelTab>
  );
}

export function RemoteTabFace({
  sessionKey,
  showDevice,
}: {
  sessionKey: string;
  showDevice: boolean;
}) {
  const target = useRemoteTarget(sessionKey);
  return target ? <RemoteTabLabel target={target} showDevice={showDevice} /> : null;
}

export function RemoteTab({
  sessionKey: key,
  showDevice,
  menu,
  onRemove,
}: {
  sessionKey: string;
  showDevice: boolean;
  menu: PanelTabMenu;
  onRemove: () => void;
}) {
  const target = useRemoteTarget(key);
  if (!target) return null;
  return (
    <PanelTab
      sessionKey={key}
      title={`${remoteTitle(target.title)} · ${target.deviceName} · ${target.workspaceName}`}
      menu={menu}
      onRemove={onRemove}
    >
      <RemoteTabLabel target={target} showDevice={showDevice} />
    </PanelTab>
  );
}

function PanelTab({
  sessionKey: key,
  title,
  file,
  menu,
  onRemove,
  children,
}: {
  sessionKey: string;
  title: string;
  file?: boolean;
  menu: PanelTabMenu;
  onRemove: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <TabItem
      readOnly
      value={key}
      label={title}
      title={title}
      face={<span className="flex min-w-0 max-w-64 items-center gap-1.5">{children}</span>}
      closeLabel={t(file ? "agentView.pane.remove_file" : "agentView.pane.remove")}
      menu={menu(file ? title : undefined)}
      tabAttrs={{ "data-agent-tab": key }}
      onDragStart={(dataTransfer) => {
        setAgentDrag(dataTransfer, key);
        beginDragInFlight();
      }}
      onActivate={() => focusPanelTab(key)}
      onClose={onRemove}
    />
  );
}

export type PanelTabMenu = (path?: string) => MenuItemSpec[];

export function panelTabMenu(
  keys: readonly string[],
  index: number,
  remove: (keys: readonly string[]) => void,
): PanelTabMenu {
  const t = i18next.t.bind(i18next);
  const key = keys[index];
  return (path) => [
    {
      kind: "item",
      label: t(path !== undefined ? "agentView.pane.remove_file" : "agentView.pane.remove"),
      onSelect: () => remove([key]),
    },
    {
      kind: "item",
      label: t("agentView.pane.remove_others"),
      onSelect: () => remove(keys.filter((each) => each !== key)),
    },
    {
      kind: "item",
      label: t("agentView.pane.remove_right"),
      onSelect: () => remove(keys.slice(index + 1)),
    },
    { kind: "item", label: t("agentView.pane.remove_all"), onSelect: () => remove(keys) },
    ...(path !== undefined
      ? [
          { kind: "separator" as const },
          {
            kind: "item" as const,
            label: t("tabBar.copy_path"),
            onSelect: () => void copyTextViaIpc(path),
          },
        ]
      : []),
  ];
}
