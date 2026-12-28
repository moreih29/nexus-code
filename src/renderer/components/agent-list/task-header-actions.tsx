import { Ellipsis, FileDiff, MessageSquarePlus, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { copyTextViaIpc } from "@/utils/clipboard";
import { Button } from "../ui/button";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { TaskHeaderAction } from "./task-row-line";

export function TaskHeaderActions({
  path,
  onShowChanges,
  onOpenTerminal,
  onOpenChat,
  onMenuOpenChange,
  children,
}: {
  path: string;
  onShowChanges: () => void;
  onOpenTerminal?: () => void;
  onOpenChat?: () => void;
  onMenuOpenChange: (open: boolean) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <TaskHeaderAction label={t("agentList.detail.show_changes")} onClick={onShowChanges}>
        <FileDiff aria-hidden className="size-3.5" />
      </TaskHeaderAction>
      {onOpenTerminal && (
        <TaskHeaderAction label={t("agentList.task.open_terminal")} onClick={onOpenTerminal}>
          <SquareTerminal aria-hidden className="size-3.5" />
        </TaskHeaderAction>
      )}
      {onOpenChat && (
        <TaskHeaderAction label={t("agentList.list.new_claude")} onClick={onOpenChat}>
          <MessageSquarePlus aria-hidden className="size-3.5" />
        </TaskHeaderAction>
      )}
      <DropdownMenuRoot onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger>
          <Button
            size="icon-sm"
            variant="ghost"
            className="size-6"
            tooltip={t("agentList.task.more")}
          >
            <Ellipsis aria-hidden className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void copyTextViaIpc(path)}>
            {t("agentList.task.copy_path")}
          </DropdownMenuItem>
          {children}
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </>
  );
}
