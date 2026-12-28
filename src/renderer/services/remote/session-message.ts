import i18next from "i18next";
import type { RemoteSession } from "../../../../packages/remote-protocol/src/rpc";
import { toldWait, waitMessage } from "../agent-sessions/row-wait";
import { failureKey } from "../chat/failure-text";
import { resumeTimeText } from "../chat/limit-resume";

export function remoteSessionMessage(
  {
    kind,
    failed,
    waiting,
    limitWait,
    last,
  }: Pick<RemoteSession, "kind" | "failed" | "waiting" | "limitWait" | "last">,
  language: string,
): string | undefined {
  if (waiting) return waitMessage(toldWait(waiting));
  if (limitWait) {
    return i18next.t("common:chat.limit_resume.status", {
      time: resumeTimeText(limitWait.at, Date.now(), language),
    });
  }
  const failure =
    failed && last && (kind === "claude" || kind === "codex") ? failureKey(kind, last) : undefined;
  return failure ? i18next.t(`common:${failure}`) : last;
}
