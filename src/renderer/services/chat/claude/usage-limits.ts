import { rec, str } from "../values";

export interface UsageLimit {
  kind: string;
  scope?: string;
  percent: number;
  resetsAt?: string;
  active: boolean;
}

const HEADER_WINDOWS = [
  ["five_hour", "session"],
  ["seven_day", "weekly_all"],
] as const;

export function usageLimitsOf(usage: unknown): UsageLimit[] {
  const rates = rec(rec(usage)?.rate_limits);
  const listed: UsageLimit[] = (Array.isArray(rates?.limits) ? rates.limits : []).flatMap((raw) => {
    const limit = rec(raw);
    const kind = str(limit?.kind);
    if (!limit || !kind || typeof limit.percent !== "number") return [];
    const scope = rec(rec(limit.scope)?.model);
    return [
      {
        kind,
        ...(str(scope?.display_name) ? { scope: str(scope?.display_name) } : {}),
        percent: limit.percent,
        resetsAt: str(limit.resets_at),
        active: limit.is_active === true,
      },
    ];
  });
  const told: UsageLimit[] = HEADER_WINDOWS.flatMap(([field, kind]) => {
    const window = rec(rates?.[field]);
    if (!window || typeof window.utilization !== "number") return [];
    if (listed.some((limit) => limit.kind === kind)) return [];
    return [{ kind, percent: window.utilization, resetsAt: str(window.resets_at), active: false }];
  });
  return [...told, ...listed];
}
