import { RefreshCw } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatPanel } from "../../../../packages/remote-protocol/src/view";
import { shownFailure } from "../../services/chat/failure-text";
import { IconButton } from "../ui/icon-button";
import { Switch } from "../ui/switch";
import { showToast } from "../ui/toast";
import { Row, Section } from "./panel-section";
import { TextButton } from "./session-side-panel";

export interface McpActions {
  signIn(server: string): Promise<unknown>;
  reopenSignIn(): void;
  cancelSignIn(): void;
  reconnect(server: string): Promise<unknown>;
  toggle(server: string, enabled: boolean): Promise<unknown>;
}

export function McpSection({
  servers,
  signingIn,
  actions,
  reveal,
  onRevealed,
  onOpen,
  openAgain,
}: {
  servers: NonNullable<ChatPanel["mcp"]> | undefined;
  signingIn: string | undefined;
  actions: McpActions | null;
  reveal?: number;
  onRevealed?: (seq: number) => void;
  onOpen?: () => void;
  openAgain?: boolean;
}) {
  const { t } = useTranslation();
  const fail = (err: Error) => showToast({ kind: "error", message: shownFailure(err.message) });
  return (
    <Section
      title={t("chat.panel.mcp.title")}
      count={servers?.length}
      empty={servers?.length === 0}
      folded
      onOpen={onOpen}
      openAgain={openAgain}
      reveal={reveal}
      onRevealed={onRevealed}
    >
      {!servers || servers.length === 0 ? (
        <div className="text-app-micro text-muted-foreground">{t("chat.panel.mcp.none")}</div>
      ) : (
        servers.map(({ name, status }) => {
          const signing = actions !== null && signingIn === name;
          return (
            <Row key={name} title={signing ? t("chat.panel.mcp.signing_in_hint") : name}>
              {signing ? (
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="break-all">{name}</span>
                  <div className="flex flex-wrap items-center gap-1 text-app-micro text-muted-foreground">
                    <span>{t("chat.panel.mcp.signing_in")}</span>
                    <TextButton onClick={actions.reopenSignIn}>
                      {t("chat.panel.mcp.reopen")}
                    </TextButton>
                    <TextButton onClick={actions.cancelSignIn}>
                      {t("chat.panel.mcp.cancel")}
                    </TextButton>
                  </div>
                </div>
              ) : (
                <span className="min-w-0 flex-1 truncate">{name}</span>
              )}
              {signing ? null : actions && status === "needs-auth" ? (
                <TextButton onClick={() => actions.signIn(name).catch(fail)}>
                  {t("chat.panel.mcp.sign_in")}
                </TextButton>
              ) : (
                <span className="shrink-0 text-app-micro whitespace-nowrap text-muted-foreground">
                  {t(`chat.panel.mcp.status.${status}`, { defaultValue: status })}
                </span>
              )}
              {actions && status !== "disabled" && !signing && (
                <IconButton
                  label={t("chat.panel.mcp.reconnect")}
                  onClick={() => actions.reconnect(name).catch(fail)}
                >
                  <RefreshCw className="size-3" />
                </IconButton>
              )}
              {actions && (
                <Switch
                  checked={status !== "disabled"}
                  onCheckedChange={(enabled) => actions.toggle(name, enabled).catch(fail)}
                  aria-label={t("chat.panel.mcp.enabled", { name })}
                />
              )}
            </Row>
          );
        })
      )}
    </Section>
  );
}

export function CodexMcpSection({
  servers,
  onRefresh,
  onReload,
  onSignIn,
  signInNames,
  signingIn,
  refreshKey,
  reveal,
}: {
  servers?: ChatPanel["mcp"];
  onRefresh?: () => Promise<void>;
  onReload?: () => Promise<void>;
  onSignIn?: (name: string) => Promise<void>;
  signInNames?: readonly string[];
  signingIn?: string;
  refreshKey?: number;
  reveal?: number;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const run = (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    void action()
      .catch((error: Error) => showToast({ kind: "error", message: shownFailure(error.message) }))
      .finally(() => {
        pending.current = false;
        setBusy(false);
      });
  };
  return (
    <Section
      title={t("chat.panel.mcp.title")}
      count={servers?.length}
      folded
      reveal={reveal}
      onOpen={onRefresh ? () => run(onRefresh) : undefined}
      openAgain={refreshKey ?? Boolean(onRefresh)}
    >
      {(onRefresh || onReload) && (
        <Row>
          {onRefresh && (
            <IconButton
              label={t("chat.panel.mcp.refresh")}
              disabled={busy}
              onClick={() => run(onRefresh)}
            >
              <RefreshCw className="size-3" />
            </IconButton>
          )}
          {onReload && (
            <TextButton onClick={() => run(onReload)} disabled={busy}>
              {t("chat.panel.mcp.reload")}
            </TextButton>
          )}
        </Row>
      )}
      {!servers?.length && (
        <div className="text-app-micro text-muted-foreground" role="status">
          {busy
            ? t("chat.panel.mcp.refreshing")
            : t(servers ? "chat.panel.mcp.none" : "chat.panel.mcp.unread")}
        </div>
      )}
      {servers?.map((server) => (
        <Row key={server.name} title={server.name}>
          <span className="min-w-0 flex-1 truncate">{server.name}</span>
          <span className="shrink-0 text-app-micro whitespace-nowrap text-muted-foreground">
            {signingIn === server.name
              ? t("chat.panel.mcp.signing_in")
              : t(`chat.panel.mcp.status.${server.status}`, { defaultValue: server.status })}
          </span>
          {onSignIn &&
            signInNames?.includes(server.name) &&
            server.status === "needs-auth" &&
            !signingIn && (
              <TextButton onClick={() => run(() => onSignIn(server.name))} disabled={busy}>
                {t("chat.panel.mcp.sign_in")}
              </TextButton>
            )}
        </Row>
      ))}
    </Section>
  );
}
