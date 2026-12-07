import { ChartNoAxesColumn, ChevronRight, Ellipsis, FolderPlus, Monitor } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { RoomPeer } from "../../../shared/remote/room";
import { remoteDisplayName } from "../../services/remote/display-name";
import { peerServes } from "../../services/remote/room";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { IconButton } from "../ui/icon-button";

export const PLATFORMS = new Map([
  ["darwin", "macOS"],
  ["win32", "Windows"],
  ["linux", "Linux"],
]);
export const PEER_ACTION_CAPABILITIES = {
  workspace: "workspace.create",
  usage: "profiles.usage.people",
} as const;
export type PeerAction = keyof typeof PEER_ACTION_CAPABILITIES;

export function hasPeerActions(peer: RoomPeer): boolean {
  return Object.values(PEER_ACTION_CAPABILITIES).some((capability) => peerServes(peer, capability));
}

export function RemotePeerActions({
  peer,
  onAction,
}: {
  peer: RoomPeer;
  onAction: (action: PeerAction) => void;
}) {
  const { t } = useTranslation();
  const workspace = peerServes(peer, PEER_ACTION_CAPABILITIES.workspace);
  const usage = peerServes(peer, PEER_ACTION_CAPABILITIES.usage);
  if (!workspace && !usage) return null;
  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger>
        <IconButton
          label={t("agentView.remote.computerActions", { device: remoteDisplayName(peer.name) })}
          data-testid="remote-peer-actions"
          size="xs"
        >
          <Ellipsis aria-hidden className="size-3.5" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {workspace && (
          <DropdownMenuItem onSelect={() => onAction("workspace")}>
            <FolderPlus aria-hidden className="mr-1.5 size-3.5" />
            {t("sidebar.add_workspace")}
          </DropdownMenuItem>
        )}
        {usage && (
          <DropdownMenuItem onSelect={() => onAction("usage")}>
            <ChartNoAxesColumn aria-hidden className="mr-1.5 size-3.5" />
            {t("agentView.remote.usage.title")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

export function OfflinePeer({ peer }: { peer: RoomPeer }) {
  const { t } = useTranslation();
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 py-1 pr-2 pl-1 text-muted-foreground"
      data-testid="remote-peer-offline"
    >
      <ChevronRight aria-hidden className="size-3.5 shrink-0 opacity-40" />
      <Monitor aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate text-app-ui-sm">{remoteDisplayName(peer.name)}</span>
      <span className="min-w-0 truncate text-app-micro">
        {PLATFORMS.get(peer.platform) ?? remoteDisplayName(peer.platform)}
      </span>
      <span className="ml-auto shrink-0 text-app-micro whitespace-nowrap">
        {t("agentView.remote.offlineTag")}
      </span>
    </div>
  );
}
