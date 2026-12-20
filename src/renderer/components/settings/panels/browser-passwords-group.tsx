import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SavedLoginList } from "../../../../shared/browser/passwords";
import { ipcCallResult, ipcListen } from "../../../ipc/client";
import { useBrowserProfilesStore } from "../../../state/stores/browser-profiles";
import { KeychainLockedRow } from "../../keychain/keychain-locked";
import { IconButton } from "../../ui/icon-button";
import { SettingsGroup } from "../section";

export function loginSite(origin: string): string {
  return origin.replace(/^https:\/\//, "");
}

export function BrowserPasswordsGroup() {
  const { t } = useTranslation("settings");
  const [available, setAvailable] = useState(false);
  const [list, setList] = useState<SavedLoginList>({ locked: false, logins: [] });
  const profiles = useBrowserProfilesStore((state) => state.profiles);

  const load = useCallback(async () => {
    const result = await ipcCallResult("browserPasswords", "list", undefined);
    if (result.ok) setList(result.value);
  }, []);

  useEffect(() => {
    let live = true;
    void ipcCallResult("browserPasswords", "available", undefined).then((result) => {
      if (live) setAvailable(result.ok && result.value);
    });
    void load();
    const stop = ipcListen("browserPasswords", "changed", () => void load());
    return () => {
      live = false;
      stop();
    };
  }, [load]);

  if (!available) return null;

  const remove = async (id: string) => {
    setList((shown) => ({ ...shown, logins: shown.logins.filter((login) => login.id !== id) }));
    await ipcCallResult("browserPasswords", "remove", { id });
  };

  return (
    <SettingsGroup
      title={t("browserPasswords.heading")}
      description={t("browserPasswords.description")}
    >
      {list.locked && <KeychainLockedRow item="passwords" />}
      {!list.locked && list.logins.length === 0 && (
        <p className="text-app-ui-sm text-muted-foreground">{t("browserPasswords.empty")}</p>
      )}
      <ul
        className="app-scrollbar flex max-h-64 flex-col gap-1 overflow-y-auto"
        data-testid="browser-passwords-list"
      >
        {list.logins.map((login) => (
          <li key={login.id} className="flex h-7 items-center gap-2 text-app-ui-sm">
            <span className="min-w-0 flex-1 truncate text-foreground">
              {loginSite(login.origin)}
            </span>
            <span className="min-w-0 max-w-[40%] truncate text-muted-foreground">
              {login.username || t("browserPasswords.noUsername")}
            </span>
            {profiles.length > 0 && (
              <span className="shrink-0 text-muted-foreground">
                {profiles.find((known) => known.id === login.profile)?.name ??
                  t("browserProfiles.default")}
              </span>
            )}
            <IconButton label={t("browserPasswords.remove")} onClick={() => void remove(login.id)}>
              <Trash2 className="size-4" aria-hidden="true" />
            </IconButton>
          </li>
        ))}
      </ul>
    </SettingsGroup>
  );
}
