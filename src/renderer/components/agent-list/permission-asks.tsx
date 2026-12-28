import { useTranslation } from "react-i18next";
import type {
  AgentRun,
  PermissionAlways,
  PermissionAnswer,
  PermissionAsk,
} from "../../../shared/claude/activity";
import { ipcCallResult, ipcSettled } from "../../ipc/client";
import { markAnswered, useUnansweredAsks } from "../../services/agent-sessions/answered-asks";
import type { AgentSession } from "../../services/agent-sessions/model";
import { agentLabel } from "./agent-status";
import { PermissionCard } from "./permission-card";

export function PermissionAsks({
  session,
  asks,
  agents,
}: {
  session: AgentSession;
  asks: readonly PermissionAsk[];
  agents: readonly AgentRun[];
}) {
  const shown = useUnansweredAsks(session, asks);
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {shown.map((ask) => (
        <AskCard
          key={ask.id}
          session={session}
          ask={ask}
          agent={agents.find((agent) => agent.id === ask.agentId)}
        />
      ))}
    </div>
  );
}

function AskCard({
  session,
  ask,
  agent,
}: {
  session: AgentSession;
  ask: PermissionAsk;
  agent: AgentRun | undefined;
}) {
  const { t } = useTranslation();

  const answer = async (choice: PermissionAnswer, message: string) => {
    const result = await ipcSettled(
      ipcCallResult("claude", "answerPermission", {
        workspaceId: session.workspaceId,
        tabId: session.tabId,
        askId: ask.id,
        answer: choice,
        ...(choice === "deny" || choice === "denyStop" ? { message } : {}),
      }),
    );
    if (!result.ok || !result.value) return t("agentList.permission.failed");
    markAnswered(session, ask.id);
    return null;
  };

  return (
    <PermissionCard
      title={
        ask.agentId === undefined
          ? t("agentList.permission.title")
          : t("agentList.permission.from_agent", {
              name: agent ? agentLabel(agent) : t("agentList.agents.label_fallback"),
            })
      }
      tool={ask.tool}
      target={ask.target}
      note={ask.note}
      canAllowAlways={ask.always.length > 0}
      always={ask.always.map((item) => alwaysLabel(item, t)).join(" · ")}
      canStop={ask.agentId === undefined}
      takesReason
      onAnswer={answer}
    />
  );
}

function alwaysLabel(
  item: PermissionAlways,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  switch (item.kind) {
    case "rule":
      return item.destination === "session"
        ? t("agentList.permission.always_session", { rule: item.rule })
        : item.rule;
    case "mode":
      return item.mode === "acceptEdits"
        ? t("agentList.permission.mode_accept_edits")
        : t("agentList.permission.mode", { mode: item.mode });
    case "directory":
      return t("agentList.permission.directory", { path: item.path });
  }
}
