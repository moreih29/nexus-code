import { Globe, History, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@/components/ui/icon-button";
import { Popover } from "@/components/ui/popover";
import { ipcCallResult } from "@/ipc/client";
import { BROWSER_PLACE_QUERY_MAX, type BrowserVisit } from "../../../../shared/browser/places";

const HOUR_MS = 3_600_000;
const SEARCH_AFTER_MS = 120;

interface HistoryButtonProps {
  openToken: number;
  profile: string | null;
  onNavigate: (url: string) => void;
}

interface Day {
  label: string;
  visits: BrowserVisit[];
}

function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

export function visitsByDay(visits: readonly BrowserVisit[], language: string): Day[] {
  const dayLabel = new Intl.DateTimeFormat(language, {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  });
  const days: Day[] = [];
  for (const visit of visits) {
    const label = dayLabel.format(visit.visitedAt);
    const last = days[days.length - 1];
    if (last?.label === label) last.visits.push(visit);
    else days.push({ label, visits: [visit] });
  }
  return days;
}

export function HistoryButton({ openToken, profile, onNavigate }: HistoryButtonProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [seenToken, setSeenToken] = useState(openToken);
  const [query, setQuery] = useState("");
  const [visits, setVisits] = useState<BrowserVisit[]>([]);

  if (openToken !== seenToken) {
    setSeenToken(openToken);
    setOpen(true);
  }

  const scope = useMemo(() => (profile ? { profile } : {}), [profile]);
  const load = useCallback(
    async (text: string) => {
      const result = await ipcCallResult("browserPlaces", "history", { query: text, ...scope });
      if (result.ok) setVisits(result.value);
    },
    [scope],
  );

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => void load(query), query ? SEARCH_AFTER_MS : 0);
    return () => clearTimeout(timer);
  }, [open, query, load]);

  const days = useMemo(() => visitsByDay(visits, i18n.language), [visits, i18n.language]);
  const time = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit" }),
    [i18n.language],
  );

  const clear = async (since: number) => {
    await ipcCallResult("browserPlaces", "clearVisits", { since, ...scope });
    await load(query);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      label={t("browser.history")}
      side="bottom"
      align="end"
      testId="browser-history"
      className="flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-96 flex-col overflow-hidden"
      trigger={
        <IconButton
          label={t("browser.history")}
          size="md"
          data-testid="browser-history-button"
          className="[&_svg]:size-4 [&_svg]:pointer-events-none"
        >
          <History aria-hidden="true" />
        </IconButton>
      }
    >
      <input
        value={query}
        maxLength={BROWSER_PLACE_QUERY_MAX}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t("browser.history_search")}
        aria-label={t("browser.history_search")}
        spellCheck={false}
        className="mx-1 mt-1 mb-2 rounded-(--radius-control) border border-[var(--surface-island-border)] bg-transparent px-2 py-1 text-foreground outline-none placeholder:text-muted-foreground focus:border-[var(--accent)]"
      />
      <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto">
        {days.length === 0 && (
          <p className="px-2 py-4 text-center text-muted-foreground">
            {t("browser.history_empty")}
          </p>
        )}
        {days.map((day) => (
          <section key={day.label}>
            <h3 className="px-2 pt-2 pb-1 text-app-label text-muted-foreground">{day.label}</h3>
            <ul>
              {day.visits.map((visit) => (
                <li
                  key={visit.url}
                  className="group flex items-center gap-1 rounded-(--radius-control) hover:bg-[var(--state-hover-bg)]"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setQuery("");
                      onNavigate(visit.url);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left"
                  >
                    <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-foreground">{visit.title || visit.url}</span>
                      <span className="truncate text-app-label text-muted-foreground">
                        {visit.url}
                      </span>
                    </span>
                    <span className="shrink-0 text-app-label tabular-nums text-muted-foreground">
                      {time.format(visit.visitedAt)}
                    </span>
                  </button>
                  <IconButton
                    label={t("browser.history_remove")}
                    className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                    onClick={() => {
                      setVisits((shown) => shown.filter((other) => other.url !== visit.url));
                      void ipcCallResult("browserPlaces", "removeVisit", {
                        url: visit.url,
                        ...scope,
                      });
                    }}
                  >
                    <X className="size-4" aria-hidden="true" />
                  </IconButton>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="mt-1 flex items-center gap-1 border-t border-[var(--surface-island-border)] px-2 pt-1 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{t("browser.history_clear")}</span>
        {(
          [
            ["browser.history_clear_hour", () => Date.now() - HOUR_MS],
            ["browser.history_clear_today", startOfToday],
            ["browser.history_clear_all", () => 0],
          ] as const
        ).map(([label, since]) => (
          <button
            key={label}
            type="button"
            onClick={() => void clear(since())}
            className="shrink-0 rounded-(--radius-control) px-2 py-1 hover:bg-[var(--state-hover-bg)] hover:text-foreground"
          >
            {t(label)}
          </button>
        ))}
      </div>
    </Popover>
  );
}
