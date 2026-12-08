import { ChevronDown, ListTodo } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileLinkSourceContext } from "../../services/chat/chat-files";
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
import { ChatMarkdown } from "./chat-markdown";
import {
  BackButton,
  type FormProps,
  giveKeys,
  passToComposer,
  REASON_CLASS,
  reasonKeys,
  useTakeKeyboard,
} from "./permission-keys";

export function PlanApproval({
  request,
  onAnswer,
  workspaceId,
  cwd,
  rootPath,
  planModeOptions,
}: FormProps & { workspaceId: string; cwd: string; rootPath: string; planModeOptions: boolean }) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const [changing, setChanging] = useState(false);
  const [feedback, setFeedback] = useState("");
  useTakeKeyboard(root, request.requestId);
  const plan = typeof request.input.plan === "string" ? request.input.plan : "";
  const approve = (mode: "acceptEdits" | "default") =>
    onAnswer(request, {
      kind: "allow",
      ...(planModeOptions
        ? { updatedPermissions: [{ type: "setMode", mode, destination: "session" }] }
        : {}),
    });
  const sendFeedback = () => {
    if (feedback.trim()) onAnswer(request, { kind: "deny", message: feedback.trim() });
  };
  const back = () => {
    setChanging(false);
    giveKeys(root.current);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the card's keys, taken as it shows
    <div
      ref={root}
      tabIndex={-1}
      className="flex flex-col gap-2 outline-none"
      onKeyDown={(event) => {
        if (changing || event.target !== event.currentTarget || isImeComposing(event)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          approve("acceptEdits");
        } else {
          passToComposer(event, event.currentTarget);
        }
      }}
    >
      <div className="flex items-center gap-2 font-semibold text-foreground">
        <ListTodo aria-hidden className="size-4 shrink-0 text-[var(--state-warning-fg)]" />
        {t("chat.plan.title")}
      </div>
      {plan && (
        <div className="app-scrollbar max-h-96 overflow-y-auto rounded-(--radius-control) border border-border px-3 py-2">
          <FileLinkSourceContext.Provider
            value={request.toolUseId ? { kind: "tool", toolUseId: request.toolUseId } : null}
          >
            <ChatMarkdown text={plan} workspaceId={workspaceId} cwd={cwd} rootPath={rootPath} />
          </FileLinkSourceContext.Provider>
        </div>
      )}
      {changing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            sendFeedback();
          }}
        >
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the user just asked to say what to change
            autoFocus
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
            onKeyDown={(event) => reasonKeys(event, sendFeedback, back)}
            placeholder={t("chat.plan.feedback_placeholder")}
            aria-label={t("chat.plan.request_changes")}
            rows={3}
            className={REASON_CLASS}
          />
          <div className="flex items-center gap-2">
            <BackButton onBack={back} />
            <span className="flex-1" />
            <Button type="submit" size="sm" className="pr-1.5" disabled={!feedback.trim()}>
              {t("chat.plan.send_feedback")}
              <Keycap>↵</Keycap>
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => setChanging(true)}>
            {t("chat.plan.request_changes")}
          </Button>
          {planModeOptions && (
            <span className="text-app-micro text-muted-foreground">
              {t("chat.plan.accept_edits")}
            </span>
          )}
          <span className="inline-flex">
            <Button
              size="sm"
              className={cn("pr-1.5", planModeOptions && "rounded-r-none")}
              title={planModeOptions ? t("chat.plan.approve_accept_edits") : undefined}
              onClick={() => approve("acceptEdits")}
            >
              {t("chat.plan.approve")}
              <Keycap>↵</Keycap>
            </Button>
            {planModeOptions && (
              <DropdownMenuRoot>
                <DropdownMenuTrigger>
                  <Button
                    size="sm"
                    className="rounded-l-none border-l border-primary-foreground/25 px-1.5"
                    title={t("chat.plan.approve_more")}
                    aria-label={t("chat.plan.approve_more")}
                  >
                    <ChevronDown className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => approve("default")}>
                    {t("chat.plan.approve_manual")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenuRoot>
            )}
          </span>
        </div>
      )}
    </div>
  );
}
