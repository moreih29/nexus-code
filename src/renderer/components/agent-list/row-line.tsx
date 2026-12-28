import { Clock, Pencil, Search, SquareTerminal, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import type { AgentSession } from "../../services/agent-sessions/model";
import { plainPreview } from "../../services/agent-sessions/preview";
import type { RowFacts } from "../../services/agent-sessions/rows";
import { COMMAND_TOOLS, EDIT_TOOLS, SEARCH_TOOLS } from "../../services/agent-sessions/tool-kinds";
import { shownFailure } from "../../services/chat/failure-text";
import { resumeTimeText } from "../../services/chat/limit-resume";
import { ClaudeIcon, CodexIcon } from "../chat/agent-icons";
import { stateLabel } from "./session-status";

export function AgentMark({
  session,
  className,
}: {
  session: Pick<AgentSession, "kind"> & Partial<Pick<AgentSession, "agent">>;
  className?: string;
}) {
  const cls = cn("size-3.5 shrink-0", className);
  if (session.kind === "codex" || session.agent === "codex") {
    return <CodexIcon aria-hidden className={cls} />;
  }
  if (session.kind === "claude" || session.agent === "claude") {
    return <ClaudeIcon aria-hidden className={cls} />;
  }
  return <SquareTerminal aria-hidden className={cn(cls, "text-muted-foreground")} />;
}

export function ToolIcon({ name }: { name: string }) {
  const cls = "size-3.5 shrink-0";
  if (EDIT_TOOLS.has(name)) return <Pencil aria-hidden className={cn(cls, "text-emerald-500")} />;
  if (COMMAND_TOOLS.has(name)) {
    return <SquareTerminal aria-hidden className={cn(cls, "text-emerald-500")} />;
  }
  if (SEARCH_TOOLS.has(name)) return <Search aria-hidden className={cn(cls, "text-emerald-500")} />;
  return <Wrench aria-hidden className={cn(cls, "text-emerald-500")} />;
}

export function useRowLine(session: AgentSession, facts: RowFacts): ReactNode {
  const { t, i18n } = useTranslation();
  const wait = facts.wait;
  if (wait?.kind === "permission" || (!wait && session.state === "permissionPending")) {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <span
          className={cn(
            "truncate font-medium text-foreground",
            wait?.kind === "permission" && wait.target ? "max-w-[60%] shrink-0" : "min-w-0",
          )}
        >
          {wait?.kind === "permission" ? wait.tool : stateLabel(session)}
        </span>
        {wait?.kind === "permission" && wait.target && (
          <span className="min-w-0 truncate font-mono text-app-micro text-muted-foreground">
            {wait.target}
          </span>
        )}
      </span>
    );
  }
  if (wait?.kind === "question" || (!wait && session.state === "needsInput")) {
    const text = wait?.kind === "question" ? wait.text : session.message;
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 truncate text-foreground">{text || stateLabel(session)}</span>
        {wait?.kind === "question" && wait.count > 1 && (
          <span className="ml-auto shrink-0 text-app-micro text-muted-foreground tabular-nums">
            {t("agentList.list.questions", { count: wait.count })}
          </span>
        )}
      </span>
    );
  }
  if (wait?.kind === "plan") {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 truncate text-foreground">
          {wait.text || t("chat.plan.title")}
        </span>
      </span>
    );
  }
  if (session.limitWait && session.phase !== "running") {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <Clock aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate" data-testid="agent-row-limit-wait">
          {t("chat.limit_resume.status", {
            time: resumeTimeText(session.limitWait.at, Date.now(), i18n.language),
          })}
        </span>
      </span>
    );
  }
  if (session.state === "error") {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-(--state-error-fg)">
        <span className="min-w-0 truncate">
          {session.message
            ? shownFailure(session.message, session.agent === "codex" ? "codex" : "claude")
            : stateLabel(session)}
        </span>
      </span>
    );
  }
  if (session.phase === "running") {
    if (facts.tool) {
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <ToolIcon name={facts.tool.name} />
          <span className="max-w-[60%] shrink-0 truncate text-foreground">{facts.tool.name}</span>
          {facts.tool.target && (
            <span className="min-w-0 truncate font-mono text-app-micro text-muted-foreground">
              {facts.tool.target}
            </span>
          )}
        </span>
      );
    }
    return session.prompt ? (
      <span className="min-w-0 truncate text-muted-foreground">{session.prompt}</span>
    ) : null;
  }
  return session.message ? (
    <span className="min-w-0 truncate text-foreground">{plainPreview(session.message)}</span>
  ) : null;
}
