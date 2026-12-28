import { memo, useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { profileOf } from "../../../shared/agent-profiles/profiles";
import { isUnder } from "../../../shared/fs/relative-path";
import { createLogger } from "../../../shared/log/renderer";
import { locationLabel } from "../../../shared/types/workspace";
import type { ChatController } from "../../services/chat/claude/controller";
import { firstVersionOf } from "../../services/chat/claude/versions";
import { goalViewOf } from "../../services/chat/goal";
import type { AgentRow } from "../../services/chat/panel";
import { usePlanUsageStore } from "../../services/chat/plan-usage";
import { type ChatTabState, takeReveal } from "../../services/chat/store";
import { chatPanelOf } from "../../services/remote/chat-panel";
import { useAgentProfilesStore } from "../../state/stores/agent-profiles";
import { useGitStore } from "../../state/stores/git";
import { useWorkspace } from "../../state/stores/workspaces";
import { profileName } from "../agent-profiles/profile-badge";
import { showToast } from "../ui/toast";
import { ConversationChildren } from "./conversation-tree";
import { usePanelAsk } from "./panel-ask";
import { McpSection } from "./panel-mcp";
import { type RemotePanelPart, SessionSidePanel } from "./session-side-panel";

const log = createLogger("chat-side-panel");

interface SidePanelProps {
  conversationTabId?: string;
  controller: ChatController;
  state: ChatTabState;
  workspaceId: string;
  cwd: string;
  rootPath: string;
  agents: readonly AgentRow[];
  onStopRun: (agentId: string) => void;
  onShowAgent: (toolUseId: string) => void;
  onShowCall?: (toolUseId: string) => void;
  onBackground?: (toolUseId: string) => void;
  onForkSession: () => void;
  className?: string;
}

export const SidePanel = memo(function SidePanel({
  conversationTabId,
  controller,
  state,
  workspaceId,
  cwd,
  rootPath,
  agents,
  onStopRun,
  onShowAgent,
  onShowCall,
  onBackground,
  onForkSession,
  className,
}: SidePanelProps) {
  const { t } = useTranslation();
  const { model } = state;
  const plan = usePlanUsageStore((s) => s.byKey[controller.usageKey()]?.claude);
  const panel = useMemo(
    () => chatPanelOf({ agent: "claude", title: "", chat: state, plan: { claude: plan } }),
    [state, plan],
  );
  const location = useWorkspace(workspaceId, (w) => w?.location);
  const profileConfig = useAgentProfilesStore((s) => s.config);
  const profile = profileOf(profileConfig, "claude", controller.profileId);
  const branch = useGitStore((s) => {
    const session = s.sessions.get(workspaceId);
    return session?.branchInfo?.current ?? session?.status?.branch?.current ?? null;
  });
  const ready = state.phase === "ready" && model.process === "running";
  const stopFailed = t("chat.panel.stop_failed");
  const onStopTask = useCallback(
    (taskId: string) =>
      controller.stopTask(taskId).catch((err: Error) => {
        log.warn(`Background task stop failed: ${err.message}`);
        showToast({ kind: "error", message: stopFailed });
      }),
    [controller, stopFailed],
  );
  const { reveal, onRevealed } = usePanelAsk(controller.key, state);
  const goal = goalViewOf(model);
  return (
    <SessionSidePanel
      scope={{
        agent: "claude",
        foldKey: controller.key,
        workspaceId,
        cwd,
        rootPath,
        computer: (location && locationLabel(location)) ?? t("chat.panel.env.local_computer"),
        profile: profileName(profile, t),
      }}
      panel={panel}
      model={model}
      history={state.history}
      agents={agents}
      controls
      goal={
        goal
          ? {
              goal,
              running: model.running,
              ...(model.turn?.startedAt !== undefined ? { startedAt: model.turn.startedAt } : {}),
            }
          : null
      }
      reveal={reveal}
      onRevealed={onRevealed}
      branch={isUnder(cwd, rootPath) ? branch : null}
      needsVersion={{
        ...(controller.supports("get_context_usage")
          ? {}
          : { context: firstVersionOf("get_context_usage") }),
        ...(controller.supports("get_usage") ? {} : { usage: firstVersionOf("get_usage") }),
        ...(controller.supports("stop_task") ? {} : { stop: firstVersionOf("stop_task") }),
      }}
      onSectionOpen={(part) => controller.refreshPanel([part])}
      openAgain={ready}
      onShowAgent={onShowAgent}
      onShowCall={onShowCall}
      onCompact={() => controller.send("/compact")}
      onStopTask={onStopTask}
      onStopRun={onStopRun}
      onBackground={onBackground}
      onRemoteControl={
        state.phase === "ready"
          ? async (enabled) => {
              await controller.setRemoteControl(enabled);
            }
          : undefined
      }
      onForkSession={onForkSession}
      mcp={<ClaudeMcp controller={controller} state={state} />}
      conversations={
        conversationTabId ? <ConversationChildren tabId={conversationTabId} /> : undefined
      }
      className={className}
      testId="chat-side-panel"
    />
  );
});

function revealSeq(state: ChatTabState, part: RemotePanelPart): number | undefined {
  return state.reveal?.part === part ? state.reveal.seq : undefined;
}

function ClaudeMcp({ controller, state }: { controller: ChatController; state: ChatTabState }) {
  const ready = state.phase === "ready" && state.model.process === "running";
  useEffect(() => {
    if (ready) controller.refreshPanel(["mcp"]);
  }, [ready, controller]);
  return (
    <McpSection
      servers={state.model.mcp}
      signingIn={state.mcpSignIn?.serverName}
      actions={{
        signIn: (server) => controller.mcpAuthenticate(server),
        reopenSignIn: () => controller.reopenMcpSignIn(),
        cancelSignIn: () => controller.cancelMcpSignIn(),
        reconnect: (server) => controller.mcpReconnect(server),
        toggle: (server, enabled) => controller.mcpToggle(server, enabled),
      }}
      onOpen={() => controller.refreshPanel(["mcp"])}
      openAgain={ready}
      reveal={revealSeq(state, "mcp")}
      onRevealed={(seq) => takeReveal(controller.key, seq)}
    />
  );
}
