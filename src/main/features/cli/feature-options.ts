import type { BrowserWindow } from "electron";
import type { AgentRun, PermissionAnswer, PermissionAsk } from "../../../shared/claude/activity";
import type { ListeningPort } from "../../../shared/pty/ports";
import type { WorkspaceLocation, WorkspaceMeta } from "../../../shared/types/workspace";
import type { WorkspaceColor } from "../../../shared/types/workspace-color";
import type { AgentChannel } from "../../infra/agent/channel";
import type { ActiveContextStore } from "../claude/active-context";
import type { ClaudeStatusBroker } from "../claude/status";
import type { ActivitySource } from "./activity";
import type { ChatAgentContext } from "./commands/agent-context";
import type { CrossWorkspacePolicy } from "./consent";
import type { CliForwards, CliNotes, CliRemote, CliServices } from "./context";

export interface SetupCliFeatureOptions {
  agentHost: ActivitySource & {
    call(method: string, args: unknown): Promise<unknown>;
    hasWorkspaceSessions?(workspaceId: string): boolean;
  };
  workspaceManager: {
    list(): WorkspaceMeta[];
    create(opts: {
      location: WorkspaceLocation;
      name?: string;
      color?: WorkspaceColor;
    }): WorkspaceMeta;
    update(
      id: string,
      partial: { pinned?: boolean; name?: string; color?: WorkspaceColor },
    ): WorkspaceMeta;
    reorder(
      id: string,
      opts: { beforeId?: string; afterId?: string; targetGroup: "pinned" | "unpinned" },
    ): WorkspaceMeta;
    getName(id: string): string | null;
    tryGetAgentChannel(id: string): Promise<AgentChannel | null>;
    connect(id: string): Promise<void>;
  };
  claudeBroker: ClaudeStatusBroker;
  claudeActivity?: {
    get(workspaceId: string, tabId: string): { agents: readonly AgentRun[] } | null;
    printRunSource?(
      workspaceId: string,
      tabId: string,
      runId: string,
    ): { home?: string } | undefined;
  };
  claudeAsks?: {
    list(workspaceId: string, tabId: string): readonly PermissionAsk[];
    answer(
      workspaceId: string,
      tabId: string,
      askId: string,
      answer: PermissionAnswer,
    ): Promise<boolean>;
  };
  remote?: () => CliRemote | null;
  onConsentsChanged?: () => void;
  stopPrintRun?: (workspaceId: string, tabId: string, agentId: string) => Promise<boolean>;
  activeContext: ActiveContextStore;
  appVersion: string;
  profileConnections: CliServices["profileConnections"];
  notificationsEnabled: () => boolean;
  setPreallowedWorkspaces: (ids: string[]) => void;
  settings: () => {
    enabled: boolean;
    crossWorkspace: CrossWorkspacePolicy;
    preallowedWorkspaces: readonly string[];
    agentContext: boolean;
  };
  getWindow: () => Pick<BrowserWindow, "webContents"> | null;
  isAppFocused: () => boolean;
  focusWindow: () => void;
  broadcast: (channel: string, event: string, args: unknown) => void;
  ports: { refresh(workspaceId: string): Promise<readonly ListeningPort[]> };
  forwards: CliForwards;
  claudeInstructions?: CliServices["claudeInstructions"];
  terminalClaudeInstructions?: CliServices["terminalClaudeInstructions"];
  notes: CliNotes;
}

export interface CliFeature {
  readonly services: CliServices;
  agentContextForChat(
    workspaceId: string,
    tabId: string,
    session?: string,
  ): Promise<ChatAgentContext | undefined>;
  noteInput(workspaceId: string, tabId: string): void;
  noteResize(workspaceId: string, tabId: string): void;
  dispose(): void;
}
