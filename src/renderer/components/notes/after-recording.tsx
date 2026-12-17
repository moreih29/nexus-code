import { ChevronDown, Settings2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PARTICIPANT_OPTIONS, type ParticipantCount } from "../../../shared/notes/transcript";
import { useSettingsUIStore } from "../../state/stores/settings-ui";
import { Button } from "../ui/button";
import { Popover } from "../ui/popover";

export interface MeetingOptions {
  participants?: ParticipantCount;
  deviceId?: string;
  language?: string;
  memo?: boolean;
  summarize?: boolean;
}

export function RecordingOptions({
  options,
  onChange,
  voicePrint,
  enabled,
}: {
  options: MeetingOptions;
  onChange: (opts: MeetingOptions) => void;
  voicePrint: boolean;
  enabled: boolean;
}) {
  const { t } = useTranslation("notes");
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const summary = options.summarize ?? enabled;
  const label = t(summary ? "recorder.after.on" : "recorder.after.off");
  const field =
    "max-w-40 truncate rounded-(--radius-control) border border-border bg-background px-1 py-1";
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next)
          void navigator.mediaDevices
            ?.enumerateDevices()
            .then((all) =>
              setDevices(
                all.filter(
                  (d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default",
                ),
              ),
            )
            .catch(() => setDevices([]));
      }}
      label={t("meeting.options")}
      side="bottom"
      align="end"
      className="w-80 p-3"
      testId="note-after-recording"
      trigger={
        <button
          type="button"
          className="inline-flex h-7 items-center gap-1 rounded-(--radius-control) px-1 text-app-ui-sm text-muted-foreground hover:bg-[var(--state-hover-bg)]"
          title={t("meeting.options")}
          aria-label={`${t("meeting.options")} · ${label}`}
          data-testid="note-after-recording-toggle"
        >
          <span className="hidden @min-[640px]/note:inline">{label}</span>
          <ChevronDown className="size-4" />
        </button>
      }
    >
      <div className="flex flex-col gap-3 text-app-ui-sm">
        <strong>{t("meeting.options")}</strong>
        <label className="flex items-center justify-between">
          {t("meeting.mic")}
          <select
            className={field}
            value={options.deviceId ?? ""}
            onChange={(e) => onChange({ ...options, deviceId: e.target.value })}
          >
            <option value="">{t("meeting.default")}</option>
            {devices.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `${t("meeting.mic")} ${i + 1}`}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center justify-between">
          {t("meeting.language")}
          <select
            className={field}
            value={options.language ?? ""}
            onChange={(e) => onChange({ ...options, language: e.target.value })}
          >
            <option value="">{t("meeting.default")}</option>
            <option value="multi">{t("recorder.participantsAuto")}</option>
            <option value="ko">한국어</option>
            <option value="en">English</option>
          </select>
        </label>
        {voicePrint && (
          <label className="flex items-center justify-between">
            {t("recorder.participants")}
            <select
              className={field}
              value={String(options.participants ?? "auto")}
              onChange={(e) =>
                onChange({
                  ...options,
                  participants: PARTICIPANT_OPTIONS.find((v) => String(v) === e.target.value),
                })
              }
            >
              {PARTICIPANT_OPTIONS.map((v) => (
                <option key={v} value={v}>
                  {v === "auto" ? t("recorder.participantsAuto") : v}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={summary}
            onChange={(e) => onChange({ ...options, summarize: e.target.checked })}
          />
          {t("meeting.once")}
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={!!options.memo}
            onChange={(e) => onChange({ ...options, memo: e.target.checked })}
          />
          {t("meeting.memo")}
        </label>
        <span className="text-app-micro text-muted-foreground">{t("meeting.notice")}</span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setOpen(false);
            useSettingsUIStore.getState().openSettingsAt("notes");
          }}
        >
          <Settings2 />
          {t("recorder.after.settings")}
        </Button>
      </div>
    </Popover>
  );
}
