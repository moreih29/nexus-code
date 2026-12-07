import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { profileOf } from "../../../shared/agent-profiles/profiles";
import { sharedClock, useSharedClock } from "../../hooks/use-now";
import type { NoticeItem } from "../../services/chat/model";
import { useAgentProfilesStore } from "../../state/stores/agent-profiles";
import { cn } from "../../utils/cn";
import { DATE_AND_TIME, dateTimeFormat } from "../../utils/intl-format";
import { relativeTime } from "../../utils/time-format";
import { ProfileDot, profileName } from "../agent-profiles/profile-badge";
import { ChatAgentContext, useAgentContext } from "./chat-agent";

import type { ShownMove } from "./message-types";

const NOTICE_TINT: Partial<Record<NoticeItem["code"], string>> = {
  error: "text-[var(--state-error-fg)]",
  dropped: "text-[var(--state-warning-fg)]",
  interrupted: "text-[var(--state-warning-fg)]",
};

const DETAIL_IN_TOOLTIP: ReadonlySet<NoticeItem["code"]> = new Set(["exited", "not_resumed"]);

export function MoveLine({ move }: { move: ShownMove }) {
  const { t } = useTranslation();
  const agent = useContext(ChatAgentContext);
  const config = useAgentProfilesStore((s) => s.config);
  const own = profileOf(config, agent, move.profileId);
  const profile = move.label === undefined ? own : { ...own, color: "gray" as const };
  const name = move.label ?? profileName(own, t);
  return (
    <div
      className="flex items-center gap-2 text-app-micro text-muted-foreground"
      role="note"
      data-testid="chat-profile-move"
    >
      <div className="h-px flex-1 bg-border" />
      <ProfileDot color={profile.color} className="size-1.5" />
      <span className="max-w-[70%] truncate">{t("chat.profile.moved", { name })}</span>
      <MessageTime at={move.at} />
      <div className="h-px flex-1 bg-border" />
    </div>
  );
}

export function Notice({ item }: { item: NoticeItem }) {
  const { t } = useTranslation();
  const label = t(`chat.notice.${item.code}`, useAgentContext());
  return (
    <div className="flex items-center gap-2 text-app-micro text-muted-foreground" role="note">
      <div className="h-px flex-1 bg-border" />
      <span
        className={cn("max-w-[70%] truncate", NOTICE_TINT[item.code])}
        title={item.detail || label}
      >
        {label}
        {item.detail && !DETAIL_IN_TOOLTIP.has(item.code) ? ` · ${item.detail}` : ""}
      </span>
      <div className="h-px flex-1 bg-border" />
    </div>
  );
}

export function MessageTime({ at }: { at?: number }) {
  const { i18n } = useTranslation();
  const now = useSharedClock(messageClock);
  if (at === undefined) return null;
  const exact = dateTimeFormat(i18n.language, DATE_AND_TIME).format(at);
  return (
    <time dateTime={new Date(at).toISOString()} title={exact} className="px-1 tabular-nums">
      {relativeTime(at, now, i18n.language)}
    </time>
  );
}

const messageClock = sharedClock(30_000);
