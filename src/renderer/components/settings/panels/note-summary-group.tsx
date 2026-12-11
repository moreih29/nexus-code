import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RecordingSummarySettings } from "../../../../shared/notes/summary";
import { ipcCallResult, mustSucceed } from "../../../ipc/client";
import { useNoteSummarySettings } from "../../../state/stores/note-summary";
import { showToast } from "../../ui/toast";
import { SettingsGroup, SettingsSwitch } from "../section";
import { ClaudeChoiceRows } from "./claude-choice-rows";

export function NoteSummaryGroup() {
  const { t } = useTranslation("notes");
  const settings = useNoteSummarySettings();
  const [busy, setBusy] = useState(false);
  const save = async (noteSummary: RecordingSummarySettings) => {
    setBusy(true);
    try {
      mustSucceed(await ipcCallResult("appState", "set", { noteSummary }));
    } catch {
      showToast({ kind: "error", message: t("summary.settings.saveFailed") });
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsGroup
      title={t("summary.settings.heading")}
      description={t("summary.settings.privacy")}
    >
      <SettingsSwitch
        label={t("summary.settings.enabled")}
        checked={settings.enabled}
        disabled={busy}
        onChange={(enabled) => void save({ ...settings, enabled })}
      />
      <ClaudeChoiceRows
        value={settings}
        disabled={busy}
        onChange={(choice) => void save({ ...settings, ...choice })}
      />
      <p className="text-app-ui-sm text-muted-foreground">{t("summary.settings.excluded")}</p>
    </SettingsGroup>
  );
}
