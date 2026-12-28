import { useTranslation } from "react-i18next";
import { type ShellChoice, sameShellChoice } from "../../../shared/pty/shell";
import { shellEntries, useInstalledShells } from "../../services/terminal/installed-shells";
import { useTerminalStore } from "../../state/stores/terminal";
import { useWorkspace } from "../../state/stores/workspaces";
import { NewTerminalItems } from "./new-session-items";

export function NewTerminalMenuItems({
  workspaceId,
  shortcut,
  onOpen,
}: {
  workspaceId: string;
  shortcut?: string;
  onOpen: (shell?: ShellChoice) => void;
}) {
  const { t } = useTranslation();
  const isLocal = useWorkspace(workspaceId, (w) => w?.location.kind === "local");
  const installed = useInstalledShells();
  const customShells = useTerminalStore((s) => s.customShells);
  const chosen = useTerminalStore((s) => s.shell);
  const defaultShell: ShellChoice | undefined =
    chosen ?? (installed ? { kind: "detected", id: installed.systemDefault.id } : undefined);
  const entries = isLocal ? shellEntries(t, installed, customShells) : [];
  const keyOf = ({ kind, id }: ShellChoice) => `${kind}:${id}`;
  return (
    <NewTerminalItems
      shells={entries.map(({ choice, name }) => ({
        key: keyOf(choice),
        name,
        isDefault: sameShellChoice(choice, defaultShell),
      }))}
      shortcut={shortcut}
      onOpen={(key) => onOpen(entries.find(({ choice }) => keyOf(choice) === key)?.choice)}
    />
  );
}
