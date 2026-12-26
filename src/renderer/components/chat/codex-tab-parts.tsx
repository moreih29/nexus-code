import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatPanel } from "../../../../packages/remote-protocol/src/view";
import { isUnder } from "../../../shared/fs/relative-path";
import { isExternalSchemeAllowed } from "../../../shared/security/url-scheme";
import { locationLabel, type WorkspaceLocation } from "../../../shared/types/workspace";
import type { CodexController } from "../../services/chat/codex/controller";
import type { CodexModel } from "../../services/chat/codex/model";
import { titledForkPoint } from "../../services/chat/codex/titled-fork";
import { goalViewOf } from "../../services/chat/goal";
import type { AssistantItem, UserItem } from "../../services/chat/model";
import type { AgentRow } from "../../services/chat/panel";
import type { ChatTabState } from "../../services/chat/store";
import { openTerminal } from "../../services/terminal/open-terminal";
import { queueStartupInput } from "../../services/terminal/pty-client";
import { agentCommandLine } from "../../services/workspace/tasks";
import { openCodexTab } from "../../state/operations/tabs";
import { useGitStore } from "../../state/stores/git";
import { profileName } from "../agent-profiles/profile-badge";
import { ProfileUsageChip } from "../agent-profiles/tab-profile";
import { useTabProfile } from "../agent-profiles/use-tab-profile";
import { CodexPanelMcp } from "../agent-view/remote-side-panel";
import { showToast } from "../ui/toast";
import { draftAgain } from "./chat-tab-actions";
import { ConversationChildren } from "./conversation-tree";
import type { MessageActions } from "./message-list";
import { usePanelAsk } from "./panel-ask";
import { SessionSidePanel } from "./session-side-panel";
import type { TypedCommand } from "./tab-commands";
import { CodexUsageLine } from "./usage-line";
import type { UsageLineOptions } from "./use-agent-tab";

export function useCodexMcpSignIn({
  controller,
  model,
  ready,
  threadId,
}: {
  controller: CodexController;
  model: CodexModel;
  ready: boolean;
  threadId: string | undefined;
}) {
  const { t } = useTranslation();
  const [signingIn, setSigningIn] = useState<{
    name: string;
    threadId?: string;
    afterSeq: number;
  } | null>(null);
  const login = model.mcpLogin;
  useEffect(() => {
    if (!signingIn) return;
    if (signingIn.threadId !== threadId || !ready) {
      setSigningIn(null);
      return;
    }
    if (!login || login.seq <= signingIn.afterSeq || login.name !== signingIn.name) return;
    setSigningIn(null);
    if (!login.success) {
      showToast({
        kind: "error",
        message: login.error ?? t("chat.panel.mcp.login_failed", { name: login.name }),
      });
    }
  }, [signingIn, threadId, ready, login, t]);
  const mcpSignIn = async (name: string) => {
    setSigningIn({ name, threadId, afterSeq: model.lastSeq });
    try {
      const result = await controller.ask("mcpServer/oauth/login", {
        name,
        ...(threadId ? { threadId } : {}),
      });
      if (
        typeof result.authorizationUrl !== "string" ||
        !/^https?:\/\//i.test(result.authorizationUrl) ||
        !isExternalSchemeAllowed(result.authorizationUrl)
      ) {
        throw new Error(t("chat.panel.mcp.login_failed", { name }));
      }
      window.open(result.authorizationUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      setSigningIn(null);
      throw error;
    }
  };
  return { signingIn, mcpSignIn };
}

export function CodexTabPanel({
  className,
  workspaceId,
  tabId,
  controller,
  model,
  steady,
  cwd,
  rootPath,
  location,
  profileId,
  panelData,
  runs,
  ready,
  threadId,
  isLocal,
  isVisible,
  historyBusy,
  signingIn,
  mcpSignIn,
  showRun,
  showCall,
  runCommand,
  onStopRun,
}: {
  className: string;
  workspaceId: string;
  tabId: string;
  controller: CodexController;
  model: CodexModel;
  steady: ChatTabState;
  cwd: string;
  rootPath: string;
  location: WorkspaceLocation | undefined;
  profileId: string;
  panelData: ChatPanel | undefined;
  runs: readonly AgentRow[];
  ready: boolean;
  threadId: string | undefined;
  isLocal: boolean;
  isVisible: boolean;
  historyBusy: boolean;
  signingIn: { name: string } | null;
  mcpSignIn: (name: string) => Promise<void>;
  showRun: (toolUseId: string | null) => void;
  showCall: (toolUseId: string) => void;
  runCommand: (command: TypedCommand) => Promise<void>;
  onStopRun: (runId: string) => void;
}) {
  const { t } = useTranslation();
  const branch = useGitStore((s) => {
    const git = s.sessions.get(workspaceId);
    return git?.branchInfo?.current ?? git?.status?.branch?.current ?? null;
  });
  const profile = useTabProfile("codex", profileId);
  const refreshMcp = async () => {
    await controller.listMcpServers();
  };
  const { reveal: panelAsk, onRevealed } = usePanelAsk(controller.key, steady);
  const panelGoal = goalViewOf(model);
  const login = model.mcpLogin;
  return (
    <SessionSidePanel
      scope={{
        agent: "codex",
        foldKey: controller.key,
        workspaceId,
        cwd,
        rootPath,
        computer: (location && locationLabel(location)) ?? t("chat.panel.env.local_computer"),
        profile: profileName(profile, t),
      }}
      panel={panelData}
      model={steady.model}
      runs={runs}
      controls
      goal={
        panelGoal
          ? { goal: panelGoal, running: model.running, startedAt: model.turn?.startedAt }
          : null
      }
      reveal={panelAsk}
      onRevealed={onRevealed}
      signedOut={model.account === null}
      branch={isUnder(cwd, rootPath) ? branch : null}
      contextUsed={model.tokens?.used}
      onShowAgent={showRun}
      onShowCall={showCall}
      onCompact={
        ready && threadId && !model.signedOut
          ? () => runCommand({ name: "compact", args: "" })
          : undefined
      }
      onStopRun={onStopRun}
      onForkSession={
        threadId && model.items.length > 0 && !historyBusy
          ? () =>
              void runCommand({ name: "fork", args: "" }).catch((err: Error) =>
                showToast({ kind: "error", message: err.message }),
              )
          : undefined
      }
      onRefreshAccount={ready ? () => controller.refreshAccount() : undefined}
      mcp={
        <CodexPanelMcp
          key={threadId}
          servers={panelData?.mcp}
          onRefresh={ready ? refreshMcp : undefined}
          onReload={
            ready && !model.running
              ? async () => {
                  if (controller.model.running) throw new Error(t("chat.codex.commands.busy"));
                  await controller.ask("config/mcpServer/reload");
                  await refreshMcp();
                }
              : undefined
          }
          onSignIn={ready && isLocal ? mcpSignIn : undefined}
          signInNames={model.mcpServers
            ?.filter((server) => server.needsLogin)
            .map((server) => server.name)}
          signingIn={signingIn?.name}
          refreshKey={ready ? login?.seq : undefined}
          reveal={panelAsk?.part === "mcp" ? panelAsk.seq : undefined}
        />
      }
      className={className}
      testId="codex-side-panel"
      conversations={isVisible ? <ConversationChildren tabId={tabId} /> : undefined}
    />
  );
}

export function CodexPlanModeButton({
  runCommand,
}: {
  runCommand: (command: TypedCommand) => Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto flex w-full max-w-[860px] px-4">
      <button
        type="button"
        className="rounded-(--radius-control) px-2 py-1 text-app-ui-sm text-accent-foreground hover:bg-accent"
        title={t("chat.codex.commands.describe.default")}
        aria-label={t("chat.codex.commands.describe.default")}
        onClick={() => {
          void runCommand({ name: "default", args: "" }).catch((error: Error) =>
            showToast({ kind: "error", message: error.message }),
          );
        }}
      >
        {t("chat.codex.commands.collaboration.plan")}
      </button>
    </div>
  );
}

export function forkCodexFrom(
  controller: CodexController,
  workspaceId: string,
  tabId: string,
  cwd: string,
  item: UserItem | AssistantItem,
): void {
  try {
    const fork = titledForkPoint(controller, workspaceId, tabId, item);
    const tab = openCodexTab(workspaceId, {
      cwd,
      fork,
      ...controller.inherited(),
    });
    draftAgain(workspaceId, tab.id, item);
  } catch (error) {
    showToast({ kind: "error", message: (error as Error).message });
  }
}

export function codexMessageActions(
  historyBusy: boolean,
  onRewind: (item: UserItem) => void,
  onFork: (item: UserItem | AssistantItem) => void,
): MessageActions {
  return {
    running: historyBusy,
    canFork: !historyBusy,
    canForkItem: (item) => !historyBusy && item.forkable === true,
    canRewindItem: (item) => item.rewindable === true,
    onFork,
    onRewind,
  };
}

export function codexSignIn(
  workspaceId: string,
  cwd: string,
  profileId: string,
  isLocal: boolean,
): void {
  const command = isLocal ? "codex login" : "codex login --device-auth";
  const { tabId: terminal } = openTerminal({ workspaceId, cwd, profile: profileId });
  queueStartupInput(
    workspaceId,
    terminal,
    (shellPath) => agentCommandLine(command, "", shellPath) ?? "",
  );
}

export function useCodexUsageLine({
  workspaceId,
  profileId,
  visible,
  model,
  use,
  onSwitch,
  onContinue,
}: UsageLineOptions<CodexModel>) {
  const { tokens, rateLimits } = model;
  return useMemo(
    () => (
      <CodexUsageLine
        workspaceId={workspaceId}
        profileId={profileId}
        visible={visible}
        tokens={tokens}
        rateLimits={rateLimits}
        trailing={(compact) => (
          <ProfileUsageChip
            agent="codex"
            workspaceId={workspaceId}
            profileId={profileId}
            use={use}
            onSwitch={onSwitch}
            onContinue={onContinue}
            compact={compact}
          />
        )}
      />
    ),
    [workspaceId, profileId, visible, tokens, rateLimits, use, onSwitch, onContinue],
  );
}
