import type { TFunction } from "i18next";
import { ExternalLink, GitFork, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatPanel } from "../../../../packages/remote-protocol/src/view";
import { shortId } from "../../../shared/util/short-id";
import { useNow } from "../../hooks/use-now";
import { shownFailure } from "../../services/chat/failure-text";
import type { ChatModel } from "../../services/chat/model";
import { modelLineOfTab } from "../../services/chat/model-line";
import { formatTokens } from "../../services/chat/usage-line";
import { cn } from "../../utils/cn";
import { usageLineOf } from "../agent-view/remote-usage";
import { CopyButton } from "../ui/copy-button";
import { IconButton } from "../ui/icon-button";
import { Switch } from "../ui/switch";
import { showToast } from "../ui/toast";
import { GoalSummary, type TabGoal } from "./goal-bar";
import { Row, Section } from "./panel-section";
import type { PanelScope } from "./session-side-panel";
import { Meter, UsageMeterRow, usageMeterKey } from "./usage-meter-row";

function shownAccount(
  t: TFunction,
  agent: PanelScope["agent"],
  account: string | undefined,
  signedOut: boolean | undefined,
): string | undefined {
  if (signedOut) return t("chat.codex.commands.status.signed_out");
  if (agent !== "codex") return account;
  if (account === "apiKey" || account === "apikey") return t("chat.panel.env.api_key");
  if (account === "chatgpt" || account === "chatgptAuthTokens") return "ChatGPT";
  if (account === "unknown") return t("chat.panel.env.account_unknown");
  return account;
}

export function PanelEnv({
  scope,
  panel,
  model,
  controls,
  branch,
  signedOut,
  onRemoteControl,
  onForkSession,
  onRefreshAccount,
  reveal,
  onRevealed,
}: {
  scope: PanelScope;
  panel: ChatPanel | undefined;
  model: ChatModel;
  controls: boolean;
  branch?: string | null;
  signedOut?: boolean;
  onRemoteControl?: (enabled: boolean) => Promise<void>;
  onForkSession?: () => void;
  onRefreshAccount?: () => Promise<void>;
  reveal?: number;
  onRevealed?: (seq: number) => void;
}) {
  const { t } = useTranslation();
  const { computer, cwd, profile } = scope;
  const modelLine = modelLineOfTab(model);
  const session = panel?.session;
  const version = session?.version ?? model.version;
  const account = shownAccount(t, scope.agent, session?.account, signedOut);
  const [refreshingAccount, setRefreshingAccount] = useState(false);
  const remote = panel?.remoteControl;
  const [switching, setSwitching] = useState(false);
  const canRemote =
    controls &&
    onRemoteControl !== undefined &&
    remote?.available === true &&
    model.process === "running" &&
    !switching;
  const turnRemote = (enabled: boolean) => {
    if (!onRemoteControl) return;
    setSwitching(true);
    onRemoteControl(enabled)
      .catch((error: Error) =>
        showToast({
          kind: "error",
          message: t("chat.panel.env.remote_failed", { error: shownFailure(error.message) }),
        }),
      )
      .finally(() => setSwitching(false));
  };
  return (
    <Section title={t("chat.panel.env.title")} reveal={reveal} onRevealed={onRevealed}>
      {remote && (
        <Field label={t("chat.panel.env.remote_control")}>
          <Switch
            checked={remote.enabled}
            disabled={!canRemote}
            onCheckedChange={turnRemote}
            aria-label={t("chat.panel.env.remote_control")}
            title={!remote.available ? t("chat.panel.env.remote_unavailable") : undefined}
          />
          {remote.enabled && remote.url && (
            <>
              <span className="min-w-0 flex-1 truncate font-mono text-app-micro" title={remote.url}>
                {remote.url}
              </span>
              <CopyButton text={remote.url} label={t("chat.panel.env.copy_url")} />
              <IconButton
                label={t("chat.panel.env.open_url")}
                onClick={() => window.open(remote.url, "_blank", "noopener,noreferrer")}
              >
                <ExternalLink className="size-3.5" />
              </IconButton>
            </>
          )}
        </Field>
      )}
      <Field label={t("chat.panel.env.computer")}>
        <span className="min-w-0 truncate text-app-micro" title={computer}>
          {computer}
        </span>
      </Field>
      <Field label={t("chat.panel.env.folder")}>
        <span className="min-w-0 truncate font-mono text-app-micro" title={cwd}>
          {cwd}
        </span>
      </Field>
      {branch && (
        <Field label={t("chat.panel.env.branch")}>
          <span className="min-w-0 truncate font-mono text-app-micro" title={branch}>
            {branch}
          </span>
        </Field>
      )}
      {session?.id && (
        <Field label={t("chat.panel.env.session")}>
          <span className="min-w-0 truncate font-mono text-app-micro" title={session.id}>
            {shortId(session.id)}
          </span>
          <CopyButton text={session.id} label={t("chat.panel.env.copy_session")} />
          {onForkSession && (
            <IconButton label={t("chat.panel.env.fork_session")} onClick={onForkSession}>
              <GitFork className="size-3.5" />
            </IconButton>
          )}
        </Field>
      )}
      {modelLine && (
        <Field label={t("chat.panel.env.model")}>
          <span className="min-w-0 truncate font-mono text-app-micro" title={modelLine}>
            {modelLine}
          </span>
        </Field>
      )}
      {version && (
        <Field label={t("chat.panel.env.version")}>
          <span className="min-w-0 truncate font-mono text-app-micro">{version}</span>
        </Field>
      )}
      {(account || onRefreshAccount) && (
        <Field label={t("chat.panel.env.account")}>
          {account && (
            <span className="min-w-0 truncate text-app-micro" title={account}>
              {account}
            </span>
          )}
          {onRefreshAccount && (
            <IconButton
              label={t("chat.panel.env.account_check")}
              disabled={refreshingAccount}
              onClick={() => {
                setRefreshingAccount(true);
                void onRefreshAccount()
                  .catch((error: Error) =>
                    showToast({ kind: "error", message: shownFailure(error.message) }),
                  )
                  .finally(() => setRefreshingAccount(false));
              }}
            >
              <RefreshCw className="size-3" />
            </IconButton>
          )}
        </Field>
      )}
      {profile && (
        <Field label={t("chat.panel.env.profile")}>
          <span className="min-w-0 truncate text-app-micro">{profile}</span>
        </Field>
      )}
    </Section>
  );
}

export function PanelContext({
  agent,
  panel,
  busy: running,
  controls,
  contextUsed,
  needsVersion,
  onCompact,
  reveal,
  onRevealed,
}: {
  agent: PanelScope["agent"];
  panel: ChatPanel | undefined;
  busy: boolean;
  controls: boolean;
  contextUsed?: number;
  needsVersion?: string;
  onCompact?: () => void | Promise<void>;
  reveal?: number;
  onRevealed?: (seq: number) => void;
}) {
  const { t } = useTranslation();
  const context = panel?.context ?? null;
  const percent =
    context && context.maxTokens > 0
      ? Math.min(100, Math.round((context.usedTokens / context.maxTokens) * 100))
      : null;
  const [compacting, setCompacting] = useState(false);
  const busy = running || compacting;
  return (
    <Section
      title={t("chat.panel.context.title")}
      count={percent !== null ? `${percent}%` : undefined}
      reveal={reveal}
      onRevealed={onRevealed}
    >
      {needsVersion ? (
        <div className="text-app-micro text-muted-foreground">
          {t("chat.panel.needs_version", { version: needsVersion })}
        </div>
      ) : !context ? (
        <div className="text-app-micro text-muted-foreground">
          {contextUsed === undefined
            ? t("chat.panel.context.unknown")
            : t("chat.panel.context.tokens_used", { used: formatTokens(contextUsed) })}
        </div>
      ) : (
        <>
          <Meter percent={percent ?? 0} />
          <div className="text-app-micro text-muted-foreground tabular-nums">
            {t("chat.panel.context.tokens", {
              used: formatTokens(context.usedTokens),
              max: formatTokens(context.maxTokens),
            })}
            {context.freeTokens !== undefined &&
              ` · ${t("chat.panel.context.free", { count: formatTokens(context.freeTokens) })}`}
          </div>
          {context.categories?.map((category) => (
            <Row key={category.name} className="text-app-micro">
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{category.name}</span>
              <span className="shrink-0 tabular-nums">{formatTokens(category.tokens)}</span>
            </Row>
          ))}
        </>
      )}
      {controls && onCompact && (
        <div className="mt-1">
          <button
            type="button"
            onClick={
              busy
                ? undefined
                : () => {
                    setCompacting(true);
                    void Promise.resolve()
                      .then(onCompact)
                      .catch((error: Error) =>
                        showToast({ kind: "error", message: shownFailure(error.message) }),
                      )
                      .finally(() => setCompacting(false));
                  }
            }
            aria-disabled={busy || undefined}
            title={busy ? t("chat.panel.context.compact_busy", { context: agent }) : undefined}
            className={cn(
              "rounded-(--radius-control) border border-border px-2 py-0.5 text-app-ui-sm whitespace-nowrap",
              busy
                ? "cursor-not-allowed opacity-40"
                : "hover:bg-[var(--state-hover-bg)] hover:text-foreground",
            )}
          >
            {t("chat.panel.context.compact")}
          </button>
        </div>
      )}
    </Section>
  );
}

export function PanelUsage({
  panel,
  needsVersion,
  onOpen,
  openAgain,
  reveal,
  onRevealed,
}: {
  panel: ChatPanel | undefined;
  needsVersion?: string;
  onOpen?: () => void;
  openAgain?: boolean;
  reveal?: number;
  onRevealed?: (seq: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const now = useNow(true, 60_000);
  const usage = usageLineOf(panel, now);
  const limits = usage ? [...usage.meters, ...usage.more] : [];
  const cost = panel?.costUsd;
  return (
    <Section
      title={t("chat.panel.usage.title")}
      onOpen={onOpen}
      openAgain={openAgain}
      reveal={reveal}
      onRevealed={onRevealed}
    >
      {cost !== undefined && cost > 0 && (
        <Row className="text-app-micro" title={t("chat.panel.usage.cost_hint")}>
          <span className="min-w-0 flex-1 truncate">{t("chat.panel.usage.cost")}</span>
          <span className="shrink-0 tabular-nums" data-testid="chat-panel-cost">
            {formatCost(cost, i18n.language)}
          </span>
        </Row>
      )}
      {needsVersion ? (
        <div className="text-app-micro text-muted-foreground">
          {t("chat.panel.needs_version", { version: needsVersion })}
        </div>
      ) : limits.length === 0 ? (
        <div className="text-app-micro text-muted-foreground">{t("chat.panel.usage.none")}</div>
      ) : (
        limits.map((limit) => (
          <UsageMeterRow
            key={usageMeterKey(limit)}
            meter={limit}
            scoped={(usage?.more.length ?? 0) > 0}
          />
        ))
      )}
    </Section>
  );
}

export function PanelGoal({ goal }: { goal: TabGoal | null | undefined }) {
  const { t } = useTranslation();
  if (!goal) return null;
  return (
    <Section title={t("chat.goal.label")}>
      <GoalSummary tab={goal} />
    </Section>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-6 items-center gap-2 text-app-ui-sm">
      <span className="w-14 shrink-0 truncate text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
    </div>
  );
}

export function formatCost(usd: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 2,
    maximumFractionDigits: usd < 1 ? 4 : 2,
  }).format(usd);
}

export function TextButton({
  onClick,
  children,
  disabled,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="shrink-0 whitespace-nowrap rounded-(--radius-control) px-1 text-app-micro text-primary disabled:opacity-40 hover:bg-[var(--state-hover-bg)]"
    >
      {children}
    </button>
  );
}
