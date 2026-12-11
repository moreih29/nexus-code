import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { VoiceCollectStatus } from "../../../../shared/remote/voice-collect";
import { ipcCallResult } from "../../../ipc/client";
import { useVoiceStore } from "../../../state/stores/voice";
import { dateTimeFormat } from "../../../utils/intl-format";
import { Button } from "../../ui/button";
import { showConfirmDialog } from "../../ui/confirm-dialog";
import { SettingsSwitch } from "../section";
import { ClaudeChoiceRows } from "./claude-choice-rows";

const REASONS = ["account", "signed-out", "missing", "limit", "server"] as const;

export function VoiceCollectRow({ onCollected }: { onCollected: () => void }) {
  const { t, i18n } = useTranslation("settings");
  const enabled = useVoiceStore((s) => s.collectTerms);
  const setEnabled = useVoiceStore((s) => s.setCollectTerms);
  const agent = useVoiceStore((s) => s.collectAgent);
  const setAgent = useVoiceStore((s) => s.setCollectAgent);
  const [status, setStatus] = useState<VoiceCollectStatus | null>(null);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void ipcCallResult("remote", "voiceCollectStatus", undefined).then((result) => {
      if (live && result.ok) setStatus(result.value);
    });
    return () => {
      live = false;
    };
  }, [enabled]);

  const choose = async (next: boolean) => {
    if (next) {
      const ok = await showConfirmDialog({
        title: t("remote.voice.collect.confirmTitle"),
        description: t("remote.voice.collect.confirmDescription"),
        hint: t("remote.voice.collect.confirmHint"),
        confirmLabel: t("remote.voice.collect.confirm"),
      });
      if (!ok) return;
    }
    setEnabled(next);
    void ipcCallResult("appState", "set", { voiceTermCollect: next });
    if (!next) void ipcCallResult("remote", "forgetDictations", undefined);
  };

  const run = async () => {
    setRunning(true);
    const result = await ipcCallResult("remote", "collectVoiceTerms", undefined);
    setRunning(false);
    if (!result.ok) return;
    setStatus(result.value);
    if (result.value.lastRun?.added) onCollected();
  };

  const last = status?.lastRun;
  const date = last
    ? dateTimeFormat(i18n.language, {
        month: "long",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(last.at))
    : "";
  const reason = last?.error
    ? t(
        `remote.voice.collect.reason.${(REASONS as readonly string[]).includes(last.error) ? last.error : "other"}`,
      )
    : "";
  const line = !last
    ? t("remote.voice.collect.never")
    : last.error
      ? t("remote.voice.collect.lastFailed", { date, reason })
      : t("remote.voice.collect.lastRun", { date, count: last.added });

  return (
    <>
      <SettingsSwitch
        label={t("remote.voice.collect.label")}
        description={t("remote.voice.collect.description")}
        checked={enabled}
        onChange={(next) => void choose(next)}
      />
      {enabled && (
        <ClaudeChoiceRows
          value={agent}
          disabled={false}
          onChange={(next) => {
            setAgent(next);
            void ipcCallResult("appState", "set", { voiceCollectAgent: next });
          }}
        />
      )}
      {enabled && (
        <div className="flex items-center justify-between gap-3 text-app-ui-sm text-muted-foreground">
          <span className="min-w-0 truncate" data-testid="voice-collect-status">
            {line}
            {status && status.pending > 0
              ? ` · ${t("remote.voice.collect.pending", { count: status.pending })}`
              : ""}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={running || status?.running === true}
            onClick={() => void run()}
          >
            {running ? t("remote.voice.collect.running") : t("remote.voice.collect.run")}
          </Button>
        </div>
      )}
    </>
  );
}
