import type { TFunction } from "i18next";
import { cutText } from "../../../../shared/util/cut-text";

const REASON_LIMIT = 256;

const AGENT_PATTERN_LEAD = /^Invalid search pattern "(?:[^"\\]|\\.)*": (?:error parsing regexp: )?/;

export function unsupportedSearchPatternReason(message: string): string | undefined {
  const lead = AGENT_PATTERN_LEAD.exec(message);
  return lead ? message.slice(lead[0].length) : undefined;
}

export function searchErrorText(message: string | undefined, t: TFunction): string {
  if (!message) return t("search.state.error");
  const reason = unsupportedSearchPatternReason(message);
  if (reason !== undefined) {
    const error = reason.length > REASON_LIMIT ? `${cutText(reason, REASON_LIMIT - 1)}…` : reason;
    return t("search.unsupportedRegex", { error });
  }
  return message;
}
