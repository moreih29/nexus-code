import i18next from "i18next";
import type { RemoteSession } from "../../../../packages/remote-protocol/src/rpc";
import { toldWait, waitMessage } from "../agent-sessions/row-wait";
import { resumeTimeText } from "../chat/limit-resume";

export function remoteSessionMessage(
  { waiting, limitWait, last }: Pick<RemoteSession, "waiting" | "limitWait" | "last">,
  language: string,
): string | undefined {
  if (waiting) return waitMessage(toldWait(waiting));
  if (limitWait) {
    return i18next.t("common:chat.limit_resume.status", {
      time: resumeTimeText(limitWait.at, Date.now(), language),
    });
  }
  return last;
}
