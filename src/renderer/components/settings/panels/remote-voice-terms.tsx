import { ChevronDown, ChevronRight, Plus, RotateCcw, Sparkles, X } from "lucide-react";
import { type ClipboardEvent, type FormEvent, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import {
  type AutoVoiceTerm,
  MAX_AUTO_VOICE_TERMS,
  MAX_VOICE_TERM_CHARS,
  MAX_VOICE_TERMS,
  type VoiceTermList,
} from "../../../../shared/remote/voice";
import { ipcCallResult } from "../../../ipc/client";
import {
  addTerms,
  pastedTerms,
  pinnedTerm,
  restoredTerm,
  withoutAutoTerms,
  withoutTerm,
} from "../../../services/voice/terms";
import { dateTimeFormat } from "../../../utils/intl-format";
import { Button } from "../../ui/button";
import { IconButton } from "../../ui/icon-button";
import { Popover } from "../../ui/popover";
import { SettingsSection } from "../section";

const AUTO_DAYS = 30;
const DAY_MS = 86_400_000;
const SOON_MS = 7 * DAY_MS;

const inputClass = cn(
  "min-w-0 flex-1 rounded-(--radius-control) border border-border bg-background px-2 py-1",
  "text-app-body text-foreground outline-none placeholder:text-muted-foreground",
  "focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
);

const chipClass =
  "inline-flex min-w-0 items-center gap-0.5 rounded-(--radius-pill) border py-px pr-0.5 pl-2 text-app-ui-sm";

function useDay() {
  const { i18n } = useTranslation("settings");
  return (at: number) =>
    dateTimeFormat(i18n.language, { month: "long", day: "numeric" }).format(new Date(at));
}

function AutoChip({
  auto,
  disabled,
  onPin,
  onRemove,
}: {
  auto: AutoVoiceTerm;
  disabled: boolean;
  onPin: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation("settings");
  const day = useDay();
  const [open, setOpen] = useState(false);
  const expires = auto.lastSeenAt + AUTO_DAYS * DAY_MS;
  const soon = expires - Date.now() < SOON_MS;
  return (
    <li
      className={cn(
        chipClass,
        "border-dashed border-[var(--state-info-border)] bg-[var(--state-info-bg)] text-foreground",
        soon && "opacity-60",
      )}
      data-testid="voice-term-auto"
    >
      <Popover
        open={open}
        onOpenChange={setOpen}
        label={t("remote.voice.terms.autoAbout", { term: auto.term })}
        side="bottom"
        align="start"
        className="w-72 p-3"
        trigger={
          <button
            type="button"
            className="inline-flex min-w-0 items-center gap-1"
            aria-label={t("remote.voice.terms.autoAbout", { term: auto.term })}
          >
            <Sparkles className="size-3 shrink-0 text-[var(--state-info-fg)]" aria-hidden="true" />
            <span className="truncate">{auto.term}</span>
          </button>
        }
      >
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5 text-app-body text-foreground">
            <span className="truncate font-medium">{auto.term}</span>
            <span className="rounded-(--radius-control) border border-border px-1 text-app-micro text-muted-foreground">
              {t("remote.voice.terms.autoTag")}
            </span>
          </div>
          <p className="text-app-ui-sm text-muted-foreground">
            {t("remote.voice.terms.autoAdded", { date: day(auto.addedAt), hits: auto.hits })}
          </p>
          <p className="text-app-ui-sm text-muted-foreground">
            {t("remote.voice.terms.autoExpires", { date: day(expires) })}
          </p>
          <div className="mt-2 flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onPin();
              }}
            >
              {t("remote.voice.terms.pin")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onRemove();
              }}
            >
              {t("remote.voice.terms.removeAuto")}
            </Button>
          </div>
        </div>
      </Popover>
      <IconButton
        size="xs"
        label={t("remote.voice.terms.remove", { term: auto.term })}
        disabled={disabled}
        onClick={onRemove}
      >
        <X className="size-3" aria-hidden="true" />
      </IconButton>
    </li>
  );
}

export function VoiceTermChips({
  list,
  disabled = false,
  onChange,
}: {
  list: VoiceTermList | "unavailable" | null;
  disabled?: boolean;
  onChange: (next: VoiceTermList) => void;
}) {
  const { t } = useTranslation("settings");
  if (list === null || list === "unavailable" || list.terms.length === 0) {
    return (
      <p className="text-app-ui-sm text-muted-foreground">
        {list === null
          ? t("remote.voice.terms.loading")
          : list === "unavailable"
            ? t("remote.voice.terms.unavailable")
            : t("remote.voice.terms.empty")}
      </p>
    );
  }
  const autos = new Map(list.auto.map((a) => [a.term.toLocaleLowerCase(), a]));
  return (
    <ul className="flex flex-wrap gap-1" aria-label={t("remote.voice.terms.label")}>
      {list.terms.map((term) => {
        const auto = autos.get(term.toLocaleLowerCase());
        if (auto) {
          return (
            <AutoChip
              key={term}
              auto={auto}
              disabled={disabled}
              onPin={() => onChange(pinnedTerm(list, auto.term))}
              onRemove={() => onChange(withoutTerm(list, term))}
            />
          );
        }
        return (
          <li key={term} className={cn(chipClass, "border-border text-foreground")}>
            <span className="truncate">{term}</span>
            <IconButton
              size="xs"
              label={t("remote.voice.terms.remove", { term })}
              disabled={disabled}
              onClick={() => onChange(withoutTerm(list, term))}
            >
              <X className="size-3" aria-hidden="true" />
            </IconButton>
          </li>
        );
      })}
    </ul>
  );
}

function ExcludedTerms({
  list,
  disabled,
  onChange,
}: {
  list: VoiceTermList;
  disabled: boolean;
  onChange: (next: VoiceTermList) => void;
}) {
  const { t } = useTranslation("settings");
  const [open, setOpen] = useState(false);
  if (!list.excluded.length && !list.auto.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="inline-flex items-center gap-1 text-app-ui-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
          aria-expanded={open}
          disabled={!list.excluded.length}
          onClick={() => setOpen((was) => !was)}
        >
          {open ? (
            <ChevronDown className="size-3" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3" aria-hidden="true" />
          )}
          {t("remote.voice.terms.excluded", { count: list.excluded.length })}
        </button>
        {list.auto.length > 0 && (
          <button
            type="button"
            className="text-app-ui-sm text-muted-foreground hover:text-destructive disabled:opacity-50"
            disabled={disabled}
            onClick={() => onChange(withoutAutoTerms(list))}
          >
            {t("remote.voice.terms.clearAuto")}
          </button>
        )}
      </div>
      {open && list.excluded.length > 0 && (
        <>
          <p className="text-app-ui-sm text-muted-foreground">
            {t("remote.voice.terms.excludedHint")}
          </p>
          <ul className="flex flex-wrap gap-1">
            {list.excluded.map((term) => (
              <li
                key={term}
                className={cn(chipClass, "border-border text-muted-foreground line-through")}
              >
                <span className="truncate">{term}</span>
                <IconButton
                  size="xs"
                  label={t("remote.voice.terms.restore", { term })}
                  disabled={disabled}
                  onClick={() => onChange(restoredTerm(list, term))}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                </IconButton>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function VoiceTermsSection({ refresh }: { refresh: number }) {
  const { t } = useTranslation("settings");
  const inputId = useId();
  const [list, setList] = useState<VoiceTermList | "unavailable" | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` asks again
  useEffect(() => {
    let live = true;
    void ipcCallResult("remote", "voiceTerms", undefined).then((result) => {
      if (live) setList(result.ok ? result.value : "unavailable");
    });
    return () => {
      live = false;
    };
  }, [refresh]);
  const ready = list && list !== "unavailable" ? list : null;

  const save = async (next: VoiceTermList): Promise<boolean> => {
    setBusy(true);
    setError(null);
    const result = await ipcCallResult("remote", "setVoiceTerms", next);
    setBusy(false);
    if (!result.ok) {
      setError(t("remote.voice.terms.saveFailed"));
      return false;
    }
    setList(result.value);
    return true;
  };

  const add = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!ready || busy) return;
    const next = addTerms(ready.terms, input);
    if (next.status === "none") {
      setInput("");
      setError(null);
    } else if (next.status === "too-long") {
      setError(t("remote.voice.terms.tooLong", { max: MAX_VOICE_TERM_CHARS }));
    } else if (next.status === "too-many") {
      setError(t("remote.voice.terms.tooMany", { max: MAX_VOICE_TERMS }));
    } else {
      const typed = input;
      setInput("");
      if (!(await save({ ...ready, terms: next.terms }))) setInput((now) => now || typed);
    }
  };

  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    if (!/[\r\n]/.test(text)) return;
    event.preventDefault();
    const field = event.currentTarget;
    const start = field.selectionStart ?? input.length;
    const end = field.selectionEnd ?? input.length;
    setInput(`${input.slice(0, start)}${pastedTerms(text)}${input.slice(end)}`);
  };

  const change = (next: VoiceTermList) => {
    if (ready && !busy) void save(next);
  };

  return (
    <SettingsSection
      label={t("remote.voice.terms.label")}
      htmlFor={inputId}
      action={
        ready && (
          <span className="text-app-ui-sm text-muted-foreground tabular-nums">
            {t("remote.voice.terms.count", {
              manual: ready.terms.length - ready.auto.length,
              auto: ready.auto.length,
              autoMax: MAX_AUTO_VOICE_TERMS,
              total: ready.terms.length,
              max: MAX_VOICE_TERMS,
            })}
          </span>
        )
      }
    >
      <form className="flex items-center gap-1.5" onSubmit={(e) => void add(e)}>
        <input
          id={inputId}
          type="text"
          className={inputClass}
          value={input}
          spellCheck={false}
          autoComplete="off"
          placeholder={t("remote.voice.terms.placeholder")}
          disabled={!ready}
          onChange={(e) => setInput(e.target.value)}
          onPaste={paste}
        />
        <IconButton
          size="md"
          label={t("remote.voice.terms.add")}
          disabled={!ready || busy || input.trim() === ""}
          onClick={() => void add()}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </IconButton>
      </form>
      {error && (
        <p className="text-app-ui-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <VoiceTermChips list={list} disabled={busy} onChange={change} />
      <p className="text-app-ui-sm text-muted-foreground">{t("remote.voice.terms.hint")}</p>
      {ready && ready.auto.length > 0 && (
        <p className="text-app-ui-sm text-muted-foreground">
          {t("remote.voice.terms.autoLegend", { days: AUTO_DAYS })}
        </p>
      )}
      {ready && <ExcludedTerms list={ready} disabled={busy} onChange={change} />}
    </SettingsSection>
  );
}
