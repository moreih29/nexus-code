import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import type { VoiceUsage } from "../../../../../packages/remote-protocol/src/voice";
import { ipcCallResult } from "../../../ipc/client";
import { useRemoteAccount } from "../../../services/remote/account";
import { useLanguageStore } from "../../../state/stores/language";
import { useVoiceStore, type VoiceLanguagePreference } from "../../../state/stores/voice";
import { dateTimeFormat } from "../../../utils/intl-format";
import { SettingsGroup, SettingsPage, SettingsRow, SettingsSwitch } from "../section";
import { SegmentedControl } from "../segmented-control";
import { VoiceCollectRow } from "./remote-voice-collect";
import { VoiceTermsSection } from "./remote-voice-terms";

const NATIVE: Record<string, string> = { en: "English", ko: "한국어" };

export function minutesOf(seconds: number): number {
  return Math.ceil(seconds / 60);
}

export function percentOf(usedSeconds: number, limitSeconds: number): number {
  if (limitSeconds <= 0) return usedSeconds > 0 ? 100 : 0;
  const percent = Math.round((usedSeconds / limitSeconds) * 100);
  return Math.min(100, usedSeconds > 0 ? Math.max(1, percent) : percent);
}

export function usageResetsAt(period: string): Date | null {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return null;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]), 1));
}

const NEAR_LIMIT = 90;

function UsageMeter({
  label,
  usedSeconds,
  limitSeconds,
}: {
  label: string;
  usedSeconds: number;
  limitSeconds: number;
}) {
  const { t } = useTranslation("settings");
  const percent = percentOf(usedSeconds, limitSeconds);
  const near = percent >= NEAR_LIMIT;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-4 text-app-ui-sm">
        <span className="truncate text-foreground">{label}</span>
        <span
          className={cn(
            "shrink-0 tabular-nums",
            near ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {t("remote.voice.usageOf", {
            used: minutesOf(usedSeconds),
            limit: Math.floor(limitSeconds / 60),
            percent,
          })}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1.5 overflow-hidden rounded-full bg-border"
      >
        <div
          className={cn("h-full rounded-full", near ? "bg-destructive" : "bg-primary")}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

export function VoiceUsageMeters({ usage }: { usage: VoiceUsage | "unavailable" | null }) {
  const { t, i18n } = useTranslation("settings");
  const ready = usage && usage !== "unavailable" ? usage : null;
  const resets = ready ? usageResetsAt(ready.period) : null;
  const aside = ready
    ? resets &&
      t("remote.voice.usageResets", {
        date: dateTimeFormat(i18n.language, { month: "long", day: "numeric" }).format(resets),
      })
    : usage === "unavailable"
      ? t("remote.voice.usageUnavailable")
      : t("remote.voice.usageLoading");
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4">
        <span className="truncate text-app-body text-foreground">{t("remote.voice.usage")}</span>
        {aside && <span className="shrink-0 text-app-ui-sm text-muted-foreground">{aside}</span>}
      </div>
      {ready && (
        <UsageMeter
          label={t("remote.voice.dictation")}
          usedSeconds={ready.usedSeconds}
          limitSeconds={ready.limitSeconds}
        />
      )}
      {ready?.note && (
        <UsageMeter
          label={t("remote.voice.noteRecording")}
          usedSeconds={ready.note.usedSeconds}
          limitSeconds={ready.note.limitSeconds}
        />
      )}
    </div>
  );
}

export function VoicePanel() {
  const { t } = useTranslation("settings");
  const state = useRemoteAccount();
  if (!state) return null;
  if (state.status !== "signed-in") {
    return (
      <SettingsPage>
        <SettingsGroup>
          <p className="text-app-ui-sm text-muted-foreground">{t("remote.voice.signedOut")}</p>
        </SettingsGroup>
      </SettingsPage>
    );
  }
  return <VoiceGroups />;
}

function VoiceGroups() {
  const { t } = useTranslation("settings");
  const language = useVoiceStore((s) => s.language);
  const setLanguage = useVoiceStore((s) => s.setLanguage);
  const sendNames = useVoiceStore((s) => s.sendNames);
  const setSendNames = useVoiceStore((s) => s.setSendNames);
  const appLanguage = useLanguageStore((s) => s.preference);
  const [usage, setUsage] = useState<VoiceUsage | "unavailable" | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    void ipcCallResult("remote", "voiceUsage", undefined).then((result) => {
      if (live) setUsage(result.ok ? result.value : "unavailable");
    });
    return () => {
      live = false;
    };
  }, []);
  const choose = (next: VoiceLanguagePreference) => {
    setLanguage(next);
    void ipcCallResult("appState", "set", { voiceLanguage: next });
  };
  const chooseSendNames = (next: boolean) => {
    setSendNames(next);
    void ipcCallResult("appState", "set", { voiceSendNames: next });
  };
  return (
    <SettingsPage>
      <SettingsGroup>
        <VoiceUsageMeters usage={usage} />
      </SettingsGroup>
      <SettingsGroup>
        <SettingsRow label={t("remote.voice.language")}>
          <SegmentedControl
            options={[
              { value: "app", label: NATIVE[appLanguage] ?? appLanguage },
              { value: "multi", label: t("remote.voice.languageMulti") },
            ]}
            value={language}
            onChange={choose}
            label={t("remote.voice.language")}
          />
        </SettingsRow>
        <SettingsSwitch
          label={t("remote.voice.sendNames")}
          description={t("remote.voice.sendNamesDescription")}
          checked={sendNames}
          onChange={chooseSendNames}
        />
      </SettingsGroup>
      <SettingsGroup>
        <VoiceTermsSection refresh={refresh} />
      </SettingsGroup>
      <SettingsGroup>
        <VoiceCollectRow onCollected={() => setRefresh((n) => n + 1)} />
      </SettingsGroup>
    </SettingsPage>
  );
}
