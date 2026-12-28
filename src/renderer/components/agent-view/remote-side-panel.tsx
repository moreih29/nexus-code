import { useTranslation } from "react-i18next";
import type { ChatPanel } from "../../../../packages/remote-protocol/src/view";
import type { AgentRow } from "../../services/chat/panel";
import { usePeerMcp } from "../../services/remote/peer-mcp";
import { peerWorkspaceId } from "../../services/remote/peer-workspace";
import type { RemoteTarget } from "../../state/stores/remote-view";
import { CodexMcpSection, McpSection } from "../chat/panel-mcp";
import {
  type RemotePanelPart,
  type SessionPanelProps,
  SessionSidePanel,
} from "../chat/session-side-panel";
import { peerProfileName } from "./remote-profile-chip";

export function remotePanelPartOf(text: string): RemotePanelPart | null {
  const match = /^\/(status|context|usage|mcp)$/i.exec(text.trim());
  return (match?.[1]?.toLowerCase() as RemotePanelPart | undefined) ?? null;
}

export function panelSummaryCounts(panel: ChatPanel | undefined, agents: readonly AgentRow[]) {
  const todos = panel?.todos ?? [];
  const context = panel?.context;
  return {
    jobs: (panel?.tasks ?? []).filter((job) => job.status === "running").length,
    agents: agents.filter((agent) => agent.status === "running").length,
    todos: todos.length
      ? { done: todos.filter((todo) => todo.status === "completed").length, total: todos.length }
      : null,
    contextPercent:
      context && context.maxTokens > 0
        ? Math.min(100, Math.round((context.usedTokens / context.maxTokens) * 100))
        : null,
  };
}

export function RemoteSidePanel({
  target,
  ...props
}: Omit<SessionPanelProps, "scope" | "mcp" | "onRefreshAccount" | "contextUsed" | "branch"> & {
  target: RemoteTarget;
  onRefreshMcp?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { panel, controls, reveal, onRefreshMcp, ...rest } = props;
  const codex = target.kind === "codex";
  return (
    <SessionSidePanel
      {...rest}
      panel={panel}
      controls={controls}
      reveal={reveal}
      scope={{
        agent: codex ? "codex" : "claude",
        foldKey: `remote:${target.deviceId}:${target.workspaceId}:${target.tabId}`,
        computer: target.deviceName,
        cwd: target.cwd ?? target.path,
        rootPath: target.path,
        workspaceId: peerWorkspaceId(target.deviceId, target.workspaceId),
        profile: target.profile ? peerProfileName(target.profile, t) : undefined,
      }}
      mcp={
        codex ? (
          <CodexMcpSection
            servers={panel?.mcp}
            onRefresh={onRefreshMcp}
            reveal={reveal?.part === "mcp" ? reveal.seq : undefined}
          />
        ) : panel?.mcp ? (
          <RemoteMcp
            target={target}
            servers={panel.mcp}
            controls={controls && panel.can?.mcp === true}
            reveal={reveal?.part === "mcp" ? reveal.seq : undefined}
          />
        ) : undefined
      }
      testId="remote-side-panel"
    />
  );
}

function RemoteMcp({
  target,
  servers,
  controls,
  reveal,
}: {
  target: RemoteTarget;
  servers: NonNullable<ChatPanel["mcp"]>;
  controls: boolean;
  reveal?: number;
}) {
  const mcp = usePeerMcp(target);
  return (
    <McpSection
      servers={servers}
      signingIn={mcp.signIn?.server}
      actions={
        controls
          ? {
              signIn: mcp.authenticate,
              reopenSignIn: mcp.reopen,
              cancelSignIn: mcp.cancel,
              reconnect: mcp.reconnect,
              toggle: mcp.toggle,
            }
          : null
      }
      reveal={reveal}
    />
  );
}
