import { useMemo } from "react";
import { useRemoteInboxStore } from "../../state/stores/remote-inbox";
import { type Inbox, inboxOf } from "../agent-sessions/inbox";
import { useInbox } from "../agent-sessions/use-inbox";

export function useAllInbox(): Inbox {
  const local = useInbox();
  const remote = useRemoteInboxStore((s) => s.items);
  return useMemo(() => inboxOf([...local.items, ...remote]), [local, remote]);
}
