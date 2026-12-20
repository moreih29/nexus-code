import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ipcCallResult } from "@/ipc/client";
import type { ListenArg } from "@/ipc/types";
import { BROWSER_LOGIN_FIELD_MAX } from "../../../../shared/browser/login";

interface BrowserLoginBarProps {
  tabId: string;
  request: NonNullable<ListenArg<"browser", "loginRequested">["request"]>;
}

const FIELD_CLASS =
  "h-6 w-40 min-w-0 shrink rounded-(--radius-control) border border-[var(--surface-island-border)] bg-transparent px-2 text-app-ui-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-ring";

export function BrowserLoginBar({ tabId, request }: BrowserLoginBarProps) {
  const { t } = useTranslation();
  const usernameRef = useRef<HTMLInputElement>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  // biome-ignore lint/correctness/useExhaustiveDependencies: request.id is not read in the body; each new request clears and refocuses the form.
  useEffect(() => {
    setUsername("");
    setPassword("");
    usernameRef.current?.focus();
  }, [request.id]);

  function answer(credentials: { username: string; password: string } | null) {
    void ipcCallResult("browser", "answerLogin", { tabId, id: request.id, ...credentials });
  }

  return (
    <form
      data-testid="browser-login-bar"
      className="flex flex-wrap items-center gap-2 border-b border-[var(--surface-island-border)] px-2 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        answer({ username, password });
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        answer(null);
      }}
    >
      <span className="min-w-0 flex-1 truncate text-app-ui-sm text-foreground">
        {t(request.proxy ? "browser.login_proxy_title" : "browser.login_title", {
          host: request.host,
        })}
        {request.realm && <span className="ml-2 text-muted-foreground">{request.realm}</span>}
      </span>
      <input
        ref={usernameRef}
        type="text"
        value={username}
        maxLength={BROWSER_LOGIN_FIELD_MAX}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        placeholder={t("browser.login_username")}
        aria-label={t("browser.login_username")}
        onChange={(event) => setUsername(event.target.value)}
        className={FIELD_CLASS}
      />
      <input
        type="password"
        value={password}
        maxLength={BROWSER_LOGIN_FIELD_MAX}
        autoComplete="off"
        placeholder={t("browser.login_password")}
        aria-label={t("browser.login_password")}
        onChange={(event) => setPassword(event.target.value)}
        className={FIELD_CLASS}
      />
      <Button type="submit" size="sm">
        {t("browser.login_submit")}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => answer(null)}>
        {t("action.cancel")}
      </Button>
    </form>
  );
}
