import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isMediaPrivacyKind, type PrivacyItem } from "../../../../shared/system/privacy";
import { ipcCallResult } from "../../../ipc/client";
import { openPrivacySettings } from "../../../services/system/privacy";
import { cn } from "../../../utils/cn";
import { Button } from "../../ui/button";
import { SettingsGroup, SettingsPage, SettingsRow } from "../section";

export function SystemPermissionsPanel() {
  const { t } = useTranslation("settings");
  const [items, setItems] = useState<PrivacyItem[] | null>(null);
  const [asking, setAsking] = useState(false);

  const load = useCallback(async () => {
    const result = await ipcCallResult("system", "privacyItems", undefined);
    if (result.ok) setItems(result.value);
  }, []);

  useEffect(() => {
    void load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);

  async function request(kind: PrivacyItem["kind"]) {
    if (!isMediaPrivacyKind(kind)) return;
    setAsking(true);
    try {
      await ipcCallResult("system", "requestMediaAccess", { kind });
      await load();
    } finally {
      setAsking(false);
    }
  }

  return (
    <SettingsPage>
      <SettingsGroup>
        <p className="text-app-ui-sm text-muted-foreground">{t("systemPermissions.description")}</p>
        {items?.map(({ kind, status }) => (
          <SettingsRow
            key={kind}
            label={t(`systemPermissions.kind.${kind}.label`)}
            description={t(`systemPermissions.kind.${kind}.description`)}
          >
            <div className="flex items-center gap-3">
              {status && (
                <span
                  className={cn(
                    "text-app-ui-sm text-muted-foreground",
                    status === "granted" && "text-[var(--state-success-fg)]",
                  )}
                >
                  {t(`systemPermissions.status.${status}`)}
                </span>
              )}
              {status === "not-asked" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={asking}
                  aria-label={`${t(`systemPermissions.kind.${kind}.label`)} · ${t("systemPermissions.request")}`}
                  onClick={() => void request(kind)}
                >
                  {t("systemPermissions.request")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`${t(`systemPermissions.kind.${kind}.label`)} · ${t("common:systemPrivacy.openSettings")}`}
                  onClick={() => openPrivacySettings(kind)}
                >
                  {t("common:systemPrivacy.openSettings")}
                </Button>
              )}
            </div>
          </SettingsRow>
        ))}
        {items?.length === 0 && (
          <p className="text-app-ui-sm text-muted-foreground">{t("systemPermissions.none")}</p>
        )}
      </SettingsGroup>
    </SettingsPage>
  );
}
