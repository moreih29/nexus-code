import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { chromeSyncKey } from "../../../../shared/browser/chrome-sync";
import type { BrowserPlaceCounts, ChromeProfile } from "../../../../shared/browser/places";
import { ipcCallResult } from "../../../ipc/client";
import { openPrivacySettings } from "../../../services/system/privacy";
import { useBookmarkBarStore } from "../../../state/stores/browser-bookmark-bar";
import { useChromeSyncStore } from "../../../state/stores/browser-chrome-sync";
import { useBrowserProfilesStore } from "../../../state/stores/browser-profiles";
import { Button } from "../../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { showToast } from "../../ui/toast";
import { SettingsGroup, SettingsSwitch } from "../section";

const DEFAULT_TARGET = "default";

export function BrowserImportGroup() {
  const { t } = useTranslation("settings");
  const [profiles, setProfiles] = useState<ChromeProfile[] | null>(null);
  const [profile, setProfile] = useState<string | null>(null);
  const [counts, setCounts] = useState<BrowserPlaceCounts | null>(null);
  const [busy, setBusy] = useState(false);
  const [signIns, setSignIns] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [passwords, setPasswords] = useState(false);
  const [takingPasswords, setTakingPasswords] = useState(false);
  const ownProfiles = useBrowserProfilesStore((state) => state.profiles);
  const [into, setInto] = useState(DEFAULT_TARGET);
  const target = ownProfiles.find((known) => known.id === into);
  const sync = useChromeSyncStore((state) => state.sync);
  const linked = sync[chromeSyncKey(target?.id)];
  const barHidden = useBookmarkBarStore((state) => state.hidden);
  const setBarHidden = useBookmarkBarStore((state) => state.setHidden);

  const targetId = target?.id;
  const refreshCounts = useCallback(async () => {
    const result = await ipcCallResult(
      "browserPlaces",
      "counts",
      targetId ? { profile: targetId } : {},
    );
    if (result.ok) setCounts(result.value);
  }, [targetId]);

  useEffect(() => {
    let live = true;
    void ipcCallResult("browserPlaces", "chromeProfiles", undefined).then((result) => {
      if (!live) return;
      const found = result.ok ? result.value : [];
      setProfiles(found);
      setProfile((chosen) => chosen ?? found[0]?.id ?? null);
    });
    void ipcCallResult("browserPlaces", "chromeSignInsAvailable", undefined).then((result) => {
      if (live) setSignIns(result.ok && result.value);
    });
    void ipcCallResult("browserPasswords", "chromeAvailable", undefined).then((result) => {
      if (live) setPasswords(result.ok && result.value);
    });
    void ipcCallResult("browserPlaces", "chromeBlocked", undefined).then((result) => {
      if (live) setBlocked(result.ok && result.value);
    });
    void refreshCounts();
    return () => {
      live = false;
    };
  }, [refreshCounts]);

  const importChosen = async () => {
    if (!profile || busy) return;
    setBusy(true);
    const result = await ipcCallResult("browserPlaces", "importChrome", {
      profile,
      ...(target ? { into: target.id } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      showToast({ kind: "error", message: t("browserImport.failed") });
      return;
    }
    showToast({ kind: "info", message: t("browserImport.done", result.value) });
    await refreshCounts();
  };

  const importSignIns = async () => {
    if (!profile || signingIn) return;
    setSigningIn(true);
    const result = await ipcCallResult("browserPlaces", "importChromeSignIns", {
      profile,
      ...(target ? { into: target.id } : {}),
    });
    setSigningIn(false);
    if (result.ok) {
      showToast({ kind: "info", message: t("browserImport.signInsDone", result.value) });
      return;
    }
    const denied = result.kind === "permission-denied";
    showToast({
      kind: "error",
      message: t(denied ? "browserImport.signInsDenied" : "browserImport.signInsFailed"),
    });
  };

  const importPasswords = async () => {
    if (!profile || takingPasswords) return;
    setTakingPasswords(true);
    const result = await ipcCallResult("browserPasswords", "importChrome", {
      profile,
      ...(target ? { into: target.id } : {}),
    });
    setTakingPasswords(false);
    if (result.ok) {
      showToast({ kind: "info", message: t("browserImport.passwordsDone", result.value) });
      return;
    }
    const key =
      result.kind === "permission-denied"
        ? "browserImport.passwordsDenied"
        : result.kind === "not-found"
          ? "browserImport.passwordsNone"
          : "browserImport.passwordsFailed";
    showToast({ kind: "error", message: t(key) });
  };

  const clear = async () => {
    const result = await ipcCallResult(
      "browserPlaces",
      "clear",
      target ? { profile: target.id } : {},
    );
    if (result.ok) setCounts({ bookmarks: 0, visits: 0 });
  };

  const stored = counts !== null && counts.bookmarks + counts.visits > 0;
  const chosen = profiles?.find((known) => known.id === profile);

  return (
    <>
      <SettingsGroup title={t("browserBookmarks.heading")}>
        <SettingsSwitch
          label={t("browserBookmarks.bar")}
          checked={!barHidden}
          onChange={(shown) => setBarHidden(!shown)}
        />
      </SettingsGroup>
      <SettingsGroup
        title={t("browserImport.heading")}
        description={t("browserImport.description")}
      >
        {profiles !== null && profiles.length === 0 && (
          <div className="flex items-center justify-between gap-2">
            <p className="text-app-ui-sm text-muted-foreground">
              {t(blocked ? "browserImport.blocked" : "browserImport.notFound")}
            </p>
            {blocked && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => openPrivacySettings("filesAndFolders")}
              >
                {t("browserImport.openSettings")}
              </Button>
            )}
          </div>
        )}
        {ownProfiles.length > 0 && profiles !== null && profiles.length > 0 && (
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-app-ui-sm text-foreground">{t("browserImport.signInsInto")}</span>
            <div className="w-40 shrink-0">
              <Select value={target?.id ?? DEFAULT_TARGET} onValueChange={setInto}>
                <SelectTrigger ariaLabel={t("browserImport.signInsInto")}>
                  <SelectValue>{target?.name ?? t("browserProfiles.default")}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT_TARGET}>{t("browserProfiles.default")}</SelectItem>
                  {ownProfiles.map((known) => (
                    <SelectItem key={known.id} value={known.id}>
                      {known.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )}
        {profiles !== null && profiles.length > 0 && (
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <Select
                value={profile ?? ""}
                onValueChange={(next) => {
                  setProfile(next);
                  if (linked) useChromeSyncStore.getState().link(target?.id ?? null, next);
                }}
              >
                <SelectTrigger ariaLabel={t("browserImport.profileLabel")}>
                  <SelectValue>{chosen?.name ?? ""}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {profiles.map((known) => (
                    <SelectItem key={known.id} value={known.id}>
                      {known.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !profile}
              onClick={() => void importChosen()}
              data-testid="browser-import-chrome"
            >
              {busy ? t("browserImport.importing") : t("browserImport.action")}
            </Button>
          </div>
        )}
        {profiles !== null && profiles.length > 0 && (
          <div className="mt-2">
            <SettingsSwitch
              label={t("browserImport.sync")}
              description={t("browserImport.syncDescription")}
              checked={linked !== undefined}
              onChange={(on) => {
                useChromeSyncStore.getState().link(target?.id ?? null, on ? profile : null);
                if (on) setTimeout(() => void refreshCounts(), 1500);
              }}
            />
          </div>
        )}
        {signIns && profiles !== null && profiles.length > 0 && (
          <div className="mt-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-app-ui-sm text-foreground">
                {t("browserImport.signInsLabel")}
              </div>
              <div className="text-app-ui-sm text-muted-foreground">
                {t("browserImport.signInsDescription")}
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={signingIn || !profile}
              onClick={() => void importSignIns()}
              data-testid="browser-import-chrome-sign-ins"
            >
              {signingIn ? t("browserImport.importing") : t("browserImport.signInsAction")}
            </Button>
          </div>
        )}
        {passwords && profiles !== null && profiles.length > 0 && (
          <div className="mt-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-app-ui-sm text-foreground">
                {t("browserImport.passwordsLabel")}
              </div>
              <div className="text-app-ui-sm text-muted-foreground">
                {t("browserImport.passwordsDescription")}
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={takingPasswords || !profile}
              onClick={() => void importPasswords()}
              data-testid="browser-import-chrome-passwords"
            >
              {takingPasswords ? t("browserImport.importing") : t("browserImport.passwordsAction")}
            </Button>
          </div>
        )}
        {stored && counts && (
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-app-ui-sm text-muted-foreground">
              {t("browserImport.stored", counts)}
            </span>
            <Button variant="ghost" size="sm" onClick={() => void clear()}>
              {t("browserImport.clear")}
            </Button>
          </div>
        )}
      </SettingsGroup>
    </>
  );
}
