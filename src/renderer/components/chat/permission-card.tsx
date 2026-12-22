import { ChevronDown, ChevronLeft, ChevronRight, Shield } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PermissionAnswer } from "../../services/chat/controller/support";
import type { PermissionRequest } from "../../services/chat/model";
import { type Scope, scopesOf } from "../../services/chat/permission-scopes";
import { cn } from "../../utils/cn";
import { isImeComposing } from "../../utils/ime";
import { Button } from "../ui/button";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Keycap } from "../ui/keycap";
import { tooltipProps } from "../ui/tooltip";
import { useAgentContext } from "./chat-agent";
import { Highlighted } from "./code-highlight";
import {
  BackButton,
  type FormProps,
  giveKeys,
  passToComposer,
  REASON_CLASS,
  reasonKeys,
  useTakeKeyboard,
} from "./permission-keys";
import { PlanApproval } from "./plan-approval";
import { QuestionForm } from "./question-form";
import { isUnsandboxed, ToolDetail, toolSummary } from "./tool-row";

interface PermissionCardProps {
  requests: PermissionRequest[];
  workspaceId: string;
  cwd: string;
  rootPath: string;
  planModeOptions?: boolean;
  onAnswer: (request: PermissionRequest, answer: PermissionAnswer) => void;
  onToMain?: () => void;
}

export function PermissionCard({
  requests,
  workspaceId,
  cwd,
  rootPath,
  planModeOptions = true,
  onAnswer,
  onToMain,
}: PermissionCardProps) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const shown = Math.min(index, requests.length - 1);
  useEffect(() => {
    if (index > requests.length - 1) setIndex(Math.max(0, requests.length - 1));
  }, [index, requests.length]);
  const request = requests[shown];
  if (!request) return null;

  return (
    <section
      className={PERMISSION_CARD_CLASS}
      aria-label={t("chat.permission.aria")}
      data-testid="chat-permission"
    >
      {onToMain && !request.agentId && (
        <div
          className="mb-2 flex items-center gap-2 text-app-micro text-muted-foreground"
          data-testid="chat-permission-main"
        >
          <span className="min-w-0 flex-1 truncate">{t("chat.strip.permission_waiting")}</span>
          <button
            type="button"
            onClick={onToMain}
            className="shrink-0 rounded-(--radius-control) px-1.5 py-0.5 font-medium whitespace-nowrap hover:bg-[var(--state-hover-bg)]"
          >
            {t("chat.strip.to_main")}
          </button>
        </div>
      )}
      {requests.length > 1 && (
        <RequestPager shown={shown} total={requests.length} onShow={setIndex} className="mb-2" />
      )}
      {request.toolName === "AskUserQuestion" ? (
        <QuestionForm key={request.requestId} request={request} onAnswer={onAnswer} />
      ) : request.toolName === "ExitPlanMode" ? (
        <PlanApproval
          key={request.requestId}
          request={request}
          onAnswer={onAnswer}
          workspaceId={workspaceId}
          cwd={cwd}
          rootPath={rootPath}
          planModeOptions={planModeOptions}
        />
      ) : (
        <ToolApproval key={request.requestId} request={request} onAnswer={onAnswer} cwd={cwd} />
      )}
    </section>
  );
}

export const PERMISSION_CARD_CLASS =
  "rounded-(--radius-raised) border border-border border-l-2 border-l-[var(--state-warning-border)] bg-popover p-3 text-app-ui-sm focus-within:border-ring focus-within:border-l-[var(--state-warning-border)]";

export function RequestPager({
  shown,
  total,
  onShow,
  className,
}: {
  shown: number;
  total: number;
  onShow: (index: number) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "flex items-center justify-end gap-1 text-app-micro text-muted-foreground",
        className,
      )}
    >
      <button
        type="button"
        disabled={shown === 0}
        onClick={() => onShow(shown - 1)}
        aria-label={t("chat.permission.previous")}
        {...tooltipProps(t("chat.permission.previous"))}
        className="rounded-(--radius-control) p-0.5 hover:bg-[var(--state-hover-bg)] disabled:opacity-40"
      >
        <ChevronLeft className="size-3.5" />
      </button>
      <span>{t("chat.permission.page", { current: shown + 1, total })}</span>
      <button
        type="button"
        disabled={shown === total - 1}
        onClick={() => onShow(shown + 1)}
        aria-label={t("chat.permission.next")}
        {...tooltipProps(t("chat.permission.next"))}
        className="rounded-(--radius-control) p-0.5 hover:bg-[var(--state-hover-bg)] disabled:opacity-40"
      >
        <ChevronRight className="size-3.5" />
      </button>
    </div>
  );
}

function ToolApproval({ request, onAnswer, cwd }: FormProps & { cwd: string }) {
  const { t } = useTranslation();
  const agent = useAgentContext();
  const root = useRef<HTMLDivElement>(null);
  const [denying, setDenying] = useState(false);
  const [message, setMessage] = useState("");
  useTakeKeyboard(root, request.requestId);
  const name = request.displayName || request.toolName;
  const tool = request.preview ?? {
    id: request.toolUseId ?? request.requestId,
    name: request.toolName,
    input: request.input,
    status: "running" as const,
    parentToolUseId: null,
  };
  const preview = request.preview !== undefined || hasPreview(request.toolName);
  const summary = wholeCommand(tool.input) ?? toolSummary(tool, cwd);
  const scopes = scopesOf(request.suggestions, t);
  const deny = (stop: boolean) =>
    onAnswer(request, { kind: stop ? "deny-stop" : "deny", message: message.trim() || undefined });
  const back = () => {
    setDenying(false);
    giveKeys(root.current);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the card's keys, taken as it shows
    <div
      ref={root}
      tabIndex={-1}
      className="flex flex-col gap-2 outline-none"
      onKeyDown={(event) => {
        if (denying || event.target !== event.currentTarget || isImeComposing(event)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          onAnswer(request, { kind: "allow" });
        } else {
          passToComposer(event, event.currentTarget);
        }
      }}
    >
      <div className="flex items-start gap-2">
        <Shield aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--state-warning-fg)]" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold text-foreground">{name}</span>
            {request.description && (
              <span className="min-w-0 text-muted-foreground">{request.description}</span>
            )}
            {request.agentId && (
              <span className="rounded-(--radius-control) bg-muted px-1.5 text-app-micro text-muted-foreground">
                {t("chat.permission.from_subagent")}
              </span>
            )}
          </div>
          {isUnsandboxed(request.input) && (
            <div className="text-app-micro text-[var(--state-warning-fg)]">
              {t("chat.tool.unsandboxed_hint")}
            </div>
          )}
          {request.decisionReason && (
            <div className="text-app-micro text-muted-foreground">{request.decisionReason}</div>
          )}
        </div>
      </div>
      {summary && !preview && (
        <div
          className={cn(
            "code-hl rounded-(--radius-control) bg-background px-2 py-1 font-mono text-foreground",
            summary.includes("\n")
              ? "max-h-40 overflow-auto whitespace-pre-wrap break-all"
              : "truncate",
          )}
          title={summary}
        >
          {request.toolName === "Bash" ? <Highlighted code={summary} language="bash" /> : summary}
        </div>
      )}
      {preview && <ToolDetail tool={tool} className="mt-0 mb-0 ml-0" />}
      {denying ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            deny(false);
          }}
        >
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the user just asked to say why
            autoFocus
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => reasonKeys(event, () => deny(false), back)}
            placeholder={t("chat.permission.deny_placeholder", agent)}
            aria-label={t("chat.permission.deny_reason")}
            rows={2}
            className={REASON_CLASS}
          />
          <div className="flex items-center gap-2">
            <BackButton onBack={back} />
            <span className="flex-1" />
            <Button type="button" size="sm" variant="outline" onClick={() => deny(true)}>
              {t("chat.permission.deny_stop")}
            </Button>
            <Button
              type="submit"
              size="sm"
              variant="outline"
              className="pr-1.5 text-[var(--state-error-fg)]"
            >
              {t("chat.permission.deny_send")}
              <Keycap>↵</Keycap>
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => setDenying(true)}>
            {t("chat.permission.deny")}
          </Button>
          {scopes.length > 0 && (
            <AllowAlways
              scopes={scopes}
              onAllow={(suggestions) => onAnswer(request, { kind: "allow-always", suggestions })}
            />
          )}
          <Button size="sm" className="pr-1.5" onClick={() => onAnswer(request, { kind: "allow" })}>
            {t("chat.permission.allow")}
            <Keycap>↵</Keycap>
          </Button>
        </div>
      )}
    </div>
  );
}

function AllowAlways({
  scopes,
  onAllow,
}: {
  scopes: Scope[];
  onAllow: (suggestions?: unknown[]) => void;
}) {
  const { t } = useTranslation();
  const several = scopes.length > 1;
  const all = (
    <Button
      size="sm"
      variant="outline"
      title={scopes.map((scope) => scope.label).join(" · ")}
      onClick={() => onAllow()}
      className={cn(several && "rounded-r-none")}
    >
      {t("chat.permission.allow_always")}
    </Button>
  );
  if (!several) return all;
  return (
    <span className="inline-flex">
      {all}
      <DropdownMenuRoot>
        <DropdownMenuTrigger>
          <Button
            size="sm"
            variant="outline"
            className="rounded-l-none border-l-0 px-1.5"
            title={t("chat.permission.allow_always_single")}
            aria-label={t("chat.permission.allow_always_single")}
          >
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {scopes.map((scope) => (
            <DropdownMenuItem key={scope.label} onSelect={() => onAllow([scope.suggestion])}>
              <span className="max-w-[420px] truncate">{scope.label}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </span>
  );
}

function wholeCommand(input: unknown): string | undefined {
  const command = (input as { command?: unknown } | undefined)?.command;
  if (typeof command !== "string") return undefined;
  const whole = command.trim();
  return whole.includes("\n") ? whole : undefined;
}

function hasPreview(toolName: string): boolean {
  return toolName === "Edit" || toolName === "Write" || toolName === "MultiEdit";
}

export { focusChatTab } from "./permission-keys";
export {
  nextUnanswered,
  ONWARD_MS,
  type Question,
  questionKey,
  readQuestions,
} from "./question-form";
export { scopesOf };
