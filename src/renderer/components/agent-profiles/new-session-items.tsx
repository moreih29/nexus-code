import { SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import { ClaudeIcon, CodexIcon } from "../chat/agent-icons";
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../ui/dropdown-menu";
import { ProfileDot } from "./profile-badge";

export interface ProfileChoice {
  readonly id: string;
  readonly name: string;
  readonly color: Parameters<typeof ProfileDot>[0]["color"];
  readonly note?: string;
  readonly warns?: boolean;
}

export function NewChatItems({
  agent,
  profiles,
  current,
  footer,
  onOpen,
}: {
  agent: ChatAgent;
  profiles: readonly ProfileChoice[];
  current?: ReactNode;
  footer?: ReactNode;
  onOpen: (profileId?: string) => void;
}) {
  const { t } = useTranslation();
  const Icon = agent === "claude" ? ClaudeIcon : CodexIcon;
  const choice = profiles.length > 1;
  return (
    <>
      <DropdownMenuItem onSelect={() => onOpen()}>
        <Icon aria-hidden className="mr-1.5 size-3.5 shrink-0" />
        <span className="flex-1">
          {t(agent === "claude" ? "tabBar.new_claude" : "tabBar.new_codex")}
        </span>
        {choice && current}
      </DropdownMenuItem>
      {choice && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Icon aria-hidden className="mr-1.5 size-3.5 shrink-0" />
            <span className="flex-1">
              {t(agent === "claude" ? "tabBar.new_claude_with" : "tabBar.new_codex_with")}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {profiles.map(({ id, name, color, note, warns }) => (
              <DropdownMenuItem key={id} onSelect={() => onOpen(id)}>
                <span className="flex flex-1 items-center gap-2">
                  <ProfileDot color={color} />
                  {name}
                </span>
                {note && (
                  <span
                    className={
                      warns ? "ml-4 text-[var(--state-warning-fg)]" : "ml-4 text-muted-foreground"
                    }
                  >
                    {note}
                  </span>
                )}
              </DropdownMenuItem>
            ))}
            {footer}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </>
  );
}

export interface ShellOption {
  readonly key: string;
  readonly name: string;
  readonly isDefault: boolean;
}

export function NewTerminalItems({
  shells,
  shortcut,
  onOpen,
}: {
  shells: readonly ShellOption[];
  shortcut?: string;
  onOpen: (shellKey?: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <DropdownMenuItem onSelect={() => onOpen()}>
        <SquareTerminal aria-hidden className="mr-1.5 size-3.5 shrink-0" />
        <span className="flex-1">{t("tabBar.new_terminal")}</span>
        {shortcut && <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>}
      </DropdownMenuItem>
      {shells.length > 1 && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <SquareTerminal aria-hidden className="mr-1.5 size-3.5 shrink-0" />
            <span className="flex-1">{t("tabBar.new_terminal_with")}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {shells.map(({ key, name, isDefault }) => (
              <DropdownMenuItem key={key} onSelect={() => onOpen(key)}>
                <span className="flex-1">{name}</span>
                {isDefault && (
                  <span className="ml-4 text-muted-foreground">{t("tabBar.default_shell")}</span>
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </>
  );
}
