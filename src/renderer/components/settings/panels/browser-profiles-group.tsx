import i18next from "i18next";
import { Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BROWSER_PROFILES_MAX,
  type BrowserProfile,
  profilePartition,
} from "../../../../shared/browser/profiles";
import { ipcCallResult } from "../../../ipc/client";
import { closeTab } from "../../../state/operations/tabs";
import { useBrowserProfilesStore } from "../../../state/stores/browser-profiles";
import { useTabsStore } from "../../../state/stores/tabs";
import { Button } from "../../ui/button";
import { showConfirmDialog } from "../../ui/confirm-dialog";
import { IconButton } from "../../ui/icon-button";
import { PromptDialog } from "../../ui/prompt-dialog";
import { SettingsGroup } from "../section";

type Naming = { kind: "add" } | { kind: "rename"; profile: BrowserProfile };

function closeTabsOf(partition: string): void {
  for (const [workspaceId, tabs] of Object.entries(useTabsStore.getState().byWorkspace)) {
    for (const tab of Object.values(tabs)) {
      if (tab.type === "browser" && tab.props.partition === partition) {
        closeTab(workspaceId, tab.id);
      }
    }
  }
}

export function BrowserProfilesGroup() {
  const { t } = useTranslation("settings");
  const profiles = useBrowserProfilesStore((state) => state.profiles);
  const [naming, setNaming] = useState<Naming | null>(null);

  const remove = async (profile: BrowserProfile) => {
    const confirmed = await showConfirmDialog({
      title: t("browserProfiles.deleteTitle"),
      description: t("browserProfiles.deleteDescription"),
      confirmLabel: i18next.t("common:action.delete"),
      cancelLabel: i18next.t("common:action.cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    closeTabsOf(profilePartition(profile.id));
    useBrowserProfilesStore.getState().remove(profile.id);
    await ipcCallResult("browserProfiles", "clear", { id: profile.id });
  };

  return (
    <SettingsGroup
      title={t("browserProfiles.heading")}
      description={t("browserProfiles.description")}
    >
      <ul className="flex flex-col gap-1" data-testid="browser-profiles">
        <li className="flex h-7 items-center text-app-ui-sm text-foreground">
          {t("browserProfiles.default")}
        </li>
        {profiles.map((profile) => (
          <li key={profile.id} className="flex h-7 items-center gap-1 text-app-ui-sm">
            <span className="min-w-0 flex-1 truncate text-foreground">{profile.name}</span>
            <IconButton
              label={t("browserProfiles.rename")}
              onClick={() => setNaming({ kind: "rename", profile })}
            >
              <Pencil className="size-4" aria-hidden="true" />
            </IconButton>
            <IconButton label={t("browserProfiles.delete")} onClick={() => void remove(profile)}>
              <Trash2 className="size-4" aria-hidden="true" />
            </IconButton>
          </li>
        ))}
      </ul>
      <div className="mt-2">
        <Button
          variant="outline"
          size="sm"
          disabled={profiles.length >= BROWSER_PROFILES_MAX}
          onClick={() => setNaming({ kind: "add" })}
          data-testid="browser-profile-add"
        >
          {t("browserProfiles.add")}
        </Button>
      </div>
      <PromptDialog
        request={
          naming === null
            ? null
            : {
                title: t(naming.kind === "add" ? "browserProfiles.add" : "browserProfiles.rename"),
                label: t("browserProfiles.name"),
                defaultValue: naming.kind === "rename" ? naming.profile.name : "",
              }
        }
        onCancel={() => setNaming(null)}
        onConfirm={(name) => {
          const request = naming;
          setNaming(null);
          if (request?.kind === "rename") {
            useBrowserProfilesStore.getState().rename(request.profile.id, name);
          } else if (request) {
            useBrowserProfilesStore.getState().add(name);
          }
        }}
      />
    </SettingsGroup>
  );
}
