import { Plus } from "lucide-react";
import { cloneElement, type ReactElement, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RpcResult } from "../../../../packages/remote-protocol/src/rpc";
import type { RoomPeer } from "../../../shared/remote/room";
import { ipcCallResult, ipcSettled } from "../../ipc/client";
import { remoteDisplayName } from "../../services/remote/display-name";
import { peerServes } from "../../services/remote/room";
import type { OpenRemoteSession } from "../../state/stores/remote-view";
import { NewChatItems, NewTerminalItems } from "../agent-profiles/new-session-items";
import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { IconButton } from "../ui/icon-button";
import { peerProfileName } from "./remote-profile-chip";
import { newPeerChat, newPeerTerminal, type PeerWorkspaceRef } from "./remote-session-actions";

export type PeerProfile = RpcResult<"profiles.list">["profiles"][number];
export type PeerShell = RpcResult<"terminal.shells">["shells"][number];

const knownProfiles = new Map<string, readonly PeerProfile[]>();
const knownShells = new Map<string, readonly PeerShell[]>();

export function RemoteNewMenu({
  peer,
  workspace,
  onOpenSession,
  trigger,
  chatsOnly = false,
  terminalFirst = false,
  children,
}: {
  peer: RoomPeer;
  workspace: { id: string; name: string; path: string };
  onOpenSession?: OpenRemoteSession;
  trigger?: ReactElement<{ onPointerEnter?: () => void }>;
  chatsOnly?: boolean;
  terminalFirst?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const chats = peerServes(peer, "chat.control");
  const terminals = !chatsOnly && peerServes(peer, "terminal.control");
  const shellsKey = `${peer.id}/${workspace.id}`;
  const [profiles, setProfiles] = useState(() => knownProfiles.get(peer.id) ?? null);
  const [shells, setShells] = useState(() => knownShells.get(shellsKey) ?? null);
  if (!chats && !terminals && !children) return null;

  const load = () => {
    if (chats) {
      void ipcSettled(ipcCallResult("remote", "peerProfiles", { deviceId: peer.id })).then(
        (result) => {
          if (!result.ok) return;
          knownProfiles.set(peer.id, result.value.profiles);
          setProfiles(result.value.profiles);
        },
      );
    }
    if (terminals) {
      void ipcSettled(
        ipcCallResult("remote", "peerTerminalShells", {
          deviceId: peer.id,
          workspaceId: workspace.id,
        }),
      ).then((result) => {
        const listed = result.ok ? result.value.shells : (knownShells.get(shellsKey) ?? []);
        knownShells.set(shellsKey, listed);
        setShells(listed);
      });
    }
  };
  const where: PeerWorkspaceRef = {
    deviceId: peer.id,
    deviceName: peer.name,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    path: workspace.path,
  };

  const preload = () => {
    if ((chats && profiles === null) || (terminals && shells === null)) load();
  };
  const terminalItems = (
    <NewTerminalItems
      shells={(shells ?? []).map(({ id, name, isDefault }) => ({
        key: id,
        name: remoteDisplayName(name),
        isDefault,
      }))}
      onOpen={(id) =>
        void newPeerTerminal(
          where,
          shells?.find((shell) => shell.id === id),
          onOpenSession,
        )
      }
    />
  );

  return (
    <DropdownMenuRoot
      onOpenChange={(open) => {
        if (open) load();
      }}
    >
      <DropdownMenuTrigger>
        {trigger ? (
          cloneElement(trigger, { onPointerEnter: preload })
        ) : (
          <IconButton
            label={t("agentView.list.newIn", { name: workspace.name })}
            size="xs"
            onPointerEnter={preload}
            data-testid="workspace-new-menu"
          >
            <Plus aria-hidden className="size-3.5" />
          </IconButton>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {terminals && terminalFirst && terminalItems}
        {chats &&
          (["claude", "codex"] as const).map((agent) => (
            <NewChatItems
              key={agent}
              agent={agent}
              profiles={(profiles ?? [])
                .filter((profile) => profile.agent === agent)
                .map(({ id, name }) => ({ id, name: peerProfileName(name, t), color: "gray" }))}
              onOpen={(id) =>
                void newPeerChat(
                  where,
                  agent,
                  profiles?.find((profile) => profile.agent === agent && profile.id === id),
                  onOpenSession,
                )
              }
            />
          ))}
        {terminals && !terminalFirst && terminalItems}
        {children}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
