import type { Session, WebContents } from "electron";

export function clearWhenLastPageCloses(): (contents: WebContents) => void {
  const open = new Map<Session, number>();
  return (contents) => {
    const { session } = contents;
    open.set(session, (open.get(session) ?? 0) + 1);
    contents.once("destroyed", () => {
      const left = (open.get(session) ?? 1) - 1;
      if (left > 0) {
        open.set(session, left);
        return;
      }
      open.delete(session);
      void Promise.allSettled([
        session.clearStorageData(),
        session.clearCache(),
        session.clearAuthCache(),
      ]);
    });
  };
}
