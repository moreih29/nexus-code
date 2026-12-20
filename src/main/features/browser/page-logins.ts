import { randomUUID } from "node:crypto";
import type { AuthInfo, WebContents } from "electron";

export interface PageLoginRequest {
  id: string;
  host: string;
  realm: string;
  proxy: boolean;
}

type Answer = (username?: string, password?: string) => void;

export class PageLogins {
  private readonly pending = new Map<string, { id: string; answer: Answer }>();

  constructor(private readonly newId: () => string = randomUUID) {}

  ask(
    tabId: string,
    info: Pick<AuthInfo, "host" | "port" | "realm" | "isProxy">,
    answer: Answer,
  ): PageLoginRequest {
    this.cancel(tabId);
    const id = this.newId();
    this.pending.set(tabId, { id, answer });
    return {
      id,
      host:
        info.port && info.port !== 443 && info.port !== 80
          ? `${info.host}:${info.port}`
          : info.host,
      realm: info.realm,
      proxy: info.isProxy,
    };
  }

  answer(
    tabId: string,
    id: string,
    credentials: { username: string; password: string } | null,
  ): boolean {
    const waiting = this.pending.get(tabId);
    if (!waiting || waiting.id !== id) return false;
    this.pending.delete(tabId);
    if (credentials) waiting.answer(credentials.username, credentials.password);
    else waiting.answer();
    return true;
  }

  cancel(tabId: string): void {
    const waiting = this.pending.get(tabId);
    if (!waiting) return;
    this.pending.delete(tabId);
    waiting.answer();
  }

  forget(tabId: string): void {
    this.pending.delete(tabId);
  }
}

export function installPageLogin(
  contents: WebContents,
  tabId: string,
  logins: PageLogins,
  shown: () => boolean,
  emit: (event: string, value: Record<string, unknown>) => void,
): void {
  contents.on("login", (event, _details, info, answer) => {
    if (!shown()) return;
    event.preventDefault();
    emit("loginRequested", { request: logins.ask(tabId, info, answer) });
  });
  contents.on("did-navigate", () => {
    logins.cancel(tabId);
    emit("loginRequested", { request: null });
  });
  contents.once("destroyed", () => logins.forget(tabId));
}
