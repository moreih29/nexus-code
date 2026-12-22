import { useEffect, useState } from "react";
import { createLogger } from "../../../../shared/log/renderer";
import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import type { CallReturn } from "../../../ipc/types";
import { readOpenHistories, removeConversationAttachments } from "../attach-retention";
import type { ListedSession } from "../sessions";
import { historyModel } from "./history";

const log = createLogger("chat-sessions");

export type ClaudeSession = CallReturn<"chat", "sessions">[number] & {
  profileId: string;
};

export function useClaudeSessions(
  workspaceId: string,
  cwd: string,
  enabled: boolean,
  profileIds: readonly string[],
): { listed: readonly ClaudeSession[] | null; failed: boolean } {
  const [failed, setFailed] = useState(false);
  const [listed, setListed] = useState<readonly ClaudeSession[] | null>(null);
  const key = profileIds.join("\n");
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const ids = key.split("\n");
    void Promise.all(
      ids.map((profileId) =>
        ipcCallResult("chat", "sessions", { workspaceId, cwd, profileId })
          .then((result) => unwrapIpcResult(result).map((session) => ({ ...session, profileId })))
          .catch((err: Error) => {
            log.warn(`sessions of ${cwd} (${profileId}) not read: ${err.message}`);
            return null;
          }),
      ),
    ).then((lists) => {
      if (!live) return;
      const none = lists.every((list) => list === null);
      setFailed(none);
      if (none) return;
      const seen = new Set<string>();
      const merged = lists
        .flatMap((list) => list ?? [])
        .sort((a, b) => b.lastModified - a.lastModified)
        .filter((session) => !seen.has(session.sessionId) && seen.add(session.sessionId));
      setListed(merged);
    });
    return () => {
      live = false;
    };
  }, [workspaceId, cwd, enabled, key]);
  return { listed, failed };
}

export async function deleteClaudeSession(
  workspaceId: string,
  cwd: string,
  session: Pick<ListedSession, "sessionId" | "profileId">,
): Promise<void> {
  const { sessionId, profileId } = session;
  const transcript = await ipcCallResult("chat", "transcript", {
    workspaceId,
    sessionId,
    ...(profileId ? { profileId } : {}),
  }).catch(() => null);
  await readOpenHistories(workspaceId);
  unwrapIpcResult(
    await ipcCallResult("chat", "deleteSession", { workspaceId, cwd, sessionId, profileId }),
  );
  if (!transcript?.ok || !transcript.value.found) return;
  const { items } = historyModel(transcript.value.lines);
  void removeConversationAttachments(workspaceId, items, cwd).catch((error: Error) =>
    log.warn(`removing session ${sessionId}'s attachments: ${error.message}`),
  );
}
