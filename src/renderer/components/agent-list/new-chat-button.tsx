import { ChevronDown, Plus } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import { ClaudeIcon, CodexIcon } from "../chat/agent-icons";
import { Button } from "../ui/button";

export function NewChatButton({
  agent,
  detail,
  mark,
  onOpen,
  renderMenu,
  testId,
}: {
  agent: ChatAgent;
  detail?: string;
  mark?: ReactNode;
  onOpen: () => void;
  renderMenu: (trigger: ReactElement<{ onPointerEnter?: () => void }>) => ReactNode;
  testId: string;
}) {
  const { t } = useTranslation();
  const Icon = agent === "claude" ? ClaudeIcon : CodexIcon;
  const label = t(agent === "claude" ? "tabBar.new_claude" : "tabBar.new_codex");
  return (
    <div className="ml-auto flex">
      <Button
        size="icon-sm"
        className="w-auto gap-1 rounded-r-none px-2 @max-[200px]/agents:px-1.5"
        tooltip={detail ? `${label} · ${detail}` : label}
        onClick={onOpen}
        data-testid={testId}
        data-agent={agent}
      >
        <Plus aria-hidden className="size-3.5" />
        <Icon aria-hidden className="size-3.5 @max-[200px]/agents:hidden" />
        {mark}
      </Button>
      {renderMenu(
        <Button
          size="icon-sm"
          className="w-6 rounded-l-none border-l border-primary-foreground/25"
          tooltip={t("agentList.list.new_chat")}
        >
          <ChevronDown aria-hidden className="size-3.5" />
        </Button>,
      )}
    </div>
  );
}
