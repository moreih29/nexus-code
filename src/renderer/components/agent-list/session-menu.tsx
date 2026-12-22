import i18next from "i18next";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ContextMenuContent,
  ContextMenuItems,
  ContextMenuRoot,
  ContextMenuTrigger,
  type MenuItemSpec,
} from "../ui/context-menu";
import { PromptDialog, type PromptRequest } from "../ui/prompt-dialog";
import { useContextMenuHandoff } from "../ui/use-context-menu-handoff";

export function sessionMenuItems(actions: { rename(): void; close(): void }): MenuItemSpec[] {
  return [
    { kind: "item", label: i18next.t("agentList.list.rename_menu"), onSelect: actions.rename },
    { kind: "separator" },
    { kind: "item", label: i18next.t("tabBar.close"), onSelect: actions.close },
  ];
}

export function SessionMenu({
  onRename,
  onClose,
  children,
}: {
  onRename: () => void;
  onClose: () => void;
  children: ReactElement;
}) {
  const handoff = useContextMenuHandoff();
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger>{children}</ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={handoff.onCloseAutoFocus}>
        <ContextMenuItems
          items={sessionMenuItems({
            rename: () => handoff.defer(onRename),
            close: () => handoff.defer(onClose),
          })}
        />
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}

export function useSessionRename<T extends { readonly title: string }>(
  rename: (session: T, title: string) => Promise<unknown>,
): { start: (session: T) => void; dialog: ReactNode } {
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useMemo<PromptRequest | null>(
    () =>
      renaming && {
        title: t("agentList.list.rename"),
        defaultValue: renaming.title,
        confirmLabel: t("action.save"),
      },
    [renaming, t],
  );
  return {
    start: setRenaming,
    dialog: (
      <PromptDialog
        request={request}
        busy={busy}
        onCancel={() => setRenaming(null)}
        onConfirm={(title) => {
          if (!renaming) return;
          setBusy(true);
          void rename(renaming, title).finally(() => {
            setBusy(false);
            setRenaming(null);
          });
        }}
      />
    ),
  };
}
