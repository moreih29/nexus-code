import { CircleAlert } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import type { PermissionAnswer } from "../../../shared/claude/activity";
import { Button } from "../ui/button";
import { tooltipProps } from "../ui/tooltip";

export function PermissionCard({
  title,
  tool,
  target,
  note,
  canAllowAlways,
  always,
  canStop,
  takesReason,
  onAnswer,
  className,
  testId,
}: {
  title: string;
  tool: string;
  target?: string;
  note?: string;
  canAllowAlways: boolean;
  always?: string;
  canStop: boolean;
  takesReason: boolean;
  onAnswer: (choice: PermissionAnswer, reason: string) => Promise<string | null>;
  className?: string;
  testId?: string;
}) {
  const { t } = useTranslation();
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const answer = async (choice: PermissionAnswer) => {
    setSending(true);
    setFailure(null);
    const failed = await onAnswer(choice, reason);
    if (failed === null) return;
    setSending(false);
    setFailure(failed);
  };
  const onDeny = (event: FormEvent) => {
    event.preventDefault();
    void answer("deny");
  };
  const stop = canStop && (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={sending}
      onClick={() => void answer("denyStop")}
    >
      {t("agentList.permission.deny_stop")}
    </Button>
  );

  return (
    <section
      aria-label={t("agentList.permission.title")}
      className={cn(
        "flex flex-col gap-2 rounded-(--radius-raised) border border-(--state-warning-fg)/40 bg-(--state-warning-fg)/5 p-3",
        className,
      )}
      data-testid={testId}
    >
      <span className="flex min-w-0 items-center gap-2 text-app-ui-sm text-(--state-warning-fg)">
        <CircleAlert aria-hidden className="size-3 shrink-0" />
        <span className="truncate">{title}</span>
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-app-body-emphasis text-foreground">{tool}</span>
          {target && (
            <span
              className="min-w-0 break-all font-mono text-app-ui-sm text-foreground"
              {...tooltipProps(target)}
            >
              {target}
            </span>
          )}
        </span>
        {note && <span className="text-app-ui-sm text-muted-foreground">{note}</span>}
      </span>
      {denying ? (
        <form onSubmit={onDeny} className="flex flex-col gap-2">
          <input
            // biome-ignore lint/a11y/noAutofocus: the user just chose to deny, and types why next
            autoFocus
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t("agentList.permission.message_placeholder")}
            aria-label={t("agentList.permission.message_placeholder")}
            disabled={sending}
            className="h-8 min-w-0 rounded-(--radius-control) border border-border bg-background px-2 text-app-ui-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
          />
          <span className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="destructive" disabled={sending}>
              {t("agentList.permission.deny_send")}
            </Button>
            {stop}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={sending}
              onClick={() => setDenying(false)}
            >
              {t("agentList.permission.cancel")}
            </Button>
          </span>
        </form>
      ) : (
        <span className="flex flex-wrap gap-2">
          <Button size="sm" disabled={sending} onClick={() => void answer("allow")}>
            {t("agentList.permission.allow")}
          </Button>
          {canAllowAlways && (
            <Button
              size="sm"
              variant="outline"
              disabled={sending}
              {...(always ? tooltipProps(always) : {})}
              onClick={() => void answer("allowAlways")}
            >
              {t("agentList.permission.allow_always")}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={sending}
            onClick={() => (takesReason ? setDenying(true) : void answer("deny"))}
          >
            {t(takesReason ? "agentList.permission.deny" : "agentList.permission.deny_send")}
          </Button>
          {!takesReason && stop}
        </span>
      )}
      {canAllowAlways && always && !denying && (
        <span className="break-all text-app-micro text-muted-foreground">
          {t("agentList.permission.always_hint", { what: always })}
        </span>
      )}
      <span
        className={cn(
          "text-app-micro",
          failure ? "text-(--state-error-fg)" : "text-muted-foreground",
        )}
        {...(failure ? { role: "alert" } : {})}
      >
        {failure ?? t("agentList.permission.terminal_too")}
      </span>
    </section>
  );
}
