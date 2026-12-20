import { KeyRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Popover } from "@/components/ui/popover";
import { showToast } from "@/components/ui/toast";
import { ipcCallResult } from "@/ipc/client";
import type { TabLogins } from "../../../../shared/browser/passwords";

const NONE: TabLogins = { form: false, locked: false, logins: [] };

export function PasswordsButton({ tabId }: { tabId: string }) {
  const { t } = useTranslation();
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<TabLogins>(NONE);

  useEffect(() => {
    let live = true;
    void ipcCallResult("browserPasswords", "available", undefined).then((result) => {
      if (live) setAvailable(result.ok && result.value);
    });
    return () => {
      live = false;
    };
  }, []);

  const load = useCallback(async () => {
    const result = await ipcCallResult("browserPasswords", "forTab", { tabId });
    setFound(result.ok ? result.value : NONE);
  }, [tabId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!available) return null;

  const fill = async (id: string) => {
    const result = await ipcCallResult("browserPasswords", "fill", { tabId, id });
    setOpen(false);
    if (!result.ok || !result.value) {
      showToast({ kind: "error", message: t("browser.passwords_fill_failed") });
    }
  };

  const save = async () => {
    const result = await ipcCallResult("browserPasswords", "saveFromTab", { tabId });
    if (result.ok && result.value) {
      showToast({ kind: "info", message: t("browser.passwords_saved") });
      await load();
      return;
    }
    showToast({ kind: "error", message: t("browser.passwords_save_failed") });
  };

  const unlock = async () => {
    await ipcCallResult("browserPasswords", "unlock", undefined);
    await load();
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t("browser.passwords")}
      side="bottom"
      align="end"
      testId="browser-passwords"
      className="flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-72 flex-col overflow-hidden"
      trigger={
        <IconButton
          label={t("browser.passwords")}
          size="md"
          data-testid="browser-passwords-button"
          className="[&_svg]:size-4 [&_svg]:pointer-events-none"
        >
          <KeyRound aria-hidden="true" />
        </IconButton>
      }
    >
      {found.locked ? (
        <div className="flex flex-col items-start gap-2 px-2 py-2">
          <p className="text-muted-foreground">{t("browser.passwords_locked")}</p>
          <Button variant="outline" size="sm" onClick={() => void unlock()}>
            {t("browser.passwords_unlock")}
          </Button>
        </div>
      ) : (
        <>
          <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto">
            {found.logins.length === 0 && (
              <p className="px-2 py-4 text-center text-muted-foreground">
                {t("browser.passwords_empty")}
              </p>
            )}
            <ul>
              {found.logins.map((login) => (
                <li key={login.id}>
                  <button
                    type="button"
                    disabled={!found.form}
                    onClick={() => void fill(login.id)}
                    data-testid="browser-passwords-fill"
                    className="flex w-full min-w-0 items-center gap-2 rounded-(--radius-control) px-2 py-1 text-left hover:bg-[var(--state-hover-bg)] disabled:opacity-50 disabled:hover:bg-transparent"
                  >
                    <KeyRound
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate text-foreground">
                      {login.username || t("browser.passwords_no_username")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="mt-1 border-t border-[var(--surface-island-border)] px-1 pt-1">
            <Button
              variant="ghost"
              size="sm"
              disabled={!found.form}
              onClick={() => void save()}
              data-testid="browser-passwords-save"
            >
              {t("browser.passwords_save")}
            </Button>
          </div>
        </>
      )}
    </Popover>
  );
}
