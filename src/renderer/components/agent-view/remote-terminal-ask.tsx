import { useTranslation } from "react-i18next";
import type { RpcParams } from "../../../../packages/remote-protocol/src/rpc";
import type { IpcResult } from "../../../shared/ipc/result";
import { ipcSettled } from "../../ipc/client";
import { shownFailure } from "../../services/chat/failure-text";
import type { TerminalAsk } from "../../state/stores/remote-view";
import { PermissionCard } from "../agent-list/permission-card";

export type TerminalDecision = RpcParams<"terminal.answer">["decision"];

export function askParts(text: string): { tool: string; target: string } {
  const at = text.indexOf(" ");
  return at < 0
    ? { tool: text, target: "" }
    : { tool: text.slice(0, at), target: text.slice(at + 1) };
}

export function RemoteTerminalAsk({
  ask,
  onAnswer,
  onAnswered,
}: {
  ask: TerminalAsk;
  onAnswer: (decision: TerminalDecision) => Promise<IpcResult<unknown>>;
  onAnswered: () => void;
}) {
  const { t } = useTranslation();
  const { tool, target } = askParts(ask.text);

  const answer = async (decision: TerminalDecision) => {
    const result = await ipcSettled(onAnswer(decision));
    if (result.ok) {
      onAnswered();
      return null;
    }
    return result.kind === "not-found"
      ? t("agentList.permission.failed")
      : t("agentView.remote.failed", { message: shownFailure(result.message) });
  };

  return (
    <div className="shrink-0 border-border border-t px-3 py-2">
      <PermissionCard
        title={
          ask.subagent
            ? t("agentList.permission.from_agent", { name: t("agentList.agents.label_fallback") })
            : t("agentList.permission.title")
        }
        tool={tool}
        target={target}
        canAllowAlways={ask.always !== false}
        canStop={ask.subagent !== true}
        takesReason={false}
        onAnswer={answer}
        className="mx-auto max-w-[860px]"
        testId="remote-terminal-ask"
      />
    </div>
  );
}
