import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { profilesOf } from "../../../shared/agent-profiles/profiles";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import { statusSummary, useProfileStatusStore } from "../../services/agent-profiles/status";
import { resolveWorkspaceProfile, useAgentProfilesStore } from "../../state/stores/agent-profiles";
import { useSettingsUIStore } from "../../state/stores/settings-ui";
import { useWorkspacesStore } from "../../state/stores/workspaces";
import { DropdownMenuItem, DropdownMenuSeparator } from "../ui/dropdown-menu";
import { NewChatItems, type ProfileChoice } from "./new-session-items";
import { ProfileChip, profileName } from "./profile-badge";

export function NewChatMenuItems({
  workspaceId,
  agent,
  onOpen,
}: {
  workspaceId: string;
  agent: ChatAgent;
  onOpen: (profileId?: string) => void;
}) {
  const { t } = useTranslation();
  const config = useAgentProfilesStore((s) => s.config);
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const statuses = useProfileStatusStore((s) => s.byId);
  const workspace = workspaces.find((w) => w.id === workspaceId);
  const profiles = useMemo(() => profilesOf(config, agent), [config, agent]);
  const resolved = useMemo(
    () =>
      workspace ? resolveWorkspaceProfile(agent, workspace, workspaces, config).profile : null,
    [agent, workspace, workspaces, config],
  );
  const local = workspace?.location.kind === "local";
  const choices = profiles.map((profile): ProfileChoice => {
    const status = local ? statuses[profile.id]?.status : undefined;
    const here = profile.id === resolved?.id;
    const note = here
      ? t("tabBar.profile_here")
      : status?.state === "signed-out"
        ? t("tabBar.profile_signed_out")
        : status?.state === "signed-in"
          ? statusSummary(agent, status, {
              personal: t("settings:profiles.status.personalOrg"),
              apiKey: t("settings:profiles.status.apiKey"),
              signedIn: t("settings:profiles.status.signedIn"),
            }).text
          : undefined;
    return {
      id: profile.id,
      name: profileName(profile, t),
      color: profile.color,
      note,
      warns: !here && status?.state === "signed-out",
    };
  });
  return (
    <NewChatItems
      agent={agent}
      profiles={choices}
      current={resolved && <ProfileChip profile={resolved} t={t} className="ml-3" />}
      footer={
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => useSettingsUIStore.getState().openSettingsAt(agent)}>
            <span className="flex-1">{t("tabBar.manage_profiles")}</span>
          </DropdownMenuItem>
        </>
      }
      onOpen={onOpen}
    />
  );
}
