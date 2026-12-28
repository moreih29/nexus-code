import i18next from "i18next";
import type { RemoteSession } from "../../../../packages/remote-protocol/src/rpc";
import { resumeTimeText } from "../chat/limit-resume";

export function remoteSessionMessage(
  { waiting, limitWait, last }: Pick<RemoteSession, "waiting" | "limitWait" | "last">,
  language: string,
): string | undefined {
  if (waiting) return waiting.text ?? i18next.t(`common:agentList.wait.${waiting.kind}`);
  if (limitWait) {
    return i18next.t("common:chat.limit_resume.status", {
      time: resumeTimeText(limitWait.at, Date.now(), language),
    });
  }
  return last;
}
