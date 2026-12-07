import { ChevronRight } from "lucide-react";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import {
  CONNECTION_AUTH,
  CONNECTION_METHODS,
  type ConnectionPreset,
  connectionPresetsFor,
} from "../../../../shared/agent-profiles/connection";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import {
  OpenKeychainButton,
  useKeychainLocked,
  useKeychainRefused,
} from "../../keychain/keychain-locked";
import { Button } from "../../ui/button";
import {
  errorClass,
  hintClass,
  inputClass,
  Label,
  NumberField,
  SettingName,
  successClass,
} from "./profile-connection-fields";
import { ProfileConnectionModels } from "./profile-connection-models";
import type { ProfileConnectionDraft } from "./use-profile-connection";

const presetNames: Record<ConnectionPreset, string> = {
  openrouter: "OpenRouter",
  zai: "z.ai",
  deepseek: "DeepSeek",
  kimi: "Kimi",
  minimax: "MiniMax",
  litellm: "LiteLLM",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  strata: "Strata",
};

export function ProfileConnectionSection({
  agent,
  draft,
}: {
  agent: ChatAgent;
  draft: ProfileConnectionDraft;
}) {
  const { t } = useTranslation("settings");
  const keysLocked = useKeychainLocked("profileKeys");
  const keychainRefused = useKeychainRefused();
  const group = useId();
  const custom = draft.method === "custom";
  const claude = agent === "claude";
  const presets = connectionPresetsFor(agent);
  return (
    <>
      <fieldset className="min-w-0 border-t border-border pt-3">
        <legend className="mb-1 text-app-body font-semibold">
          {t("profiles.connection.method")}
        </legend>
        <div className="overflow-hidden rounded-(--radius-control) border border-border bg-background">
          {CONNECTION_METHODS.map((method) => (
            <label
              key={method}
              className={cn(
                "flex cursor-pointer items-start gap-2.5 border-b border-border px-3 py-2 last:border-b-0",
                draft.method === method && "bg-primary/15",
              )}
            >
              <input
                type="radio"
                name={group}
                className="mt-0.5 size-4"
                checked={draft.method === method}
                onChange={() => draft.changeMethod(method)}
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-app-body font-medium">
                  {t(`profiles.connection.methods.${method}.${agent}.label`)}
                </span>
                <span className={hintClass}>
                  {t(`profiles.connection.methods.${method}.${agent}.hint`)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {draft.method !== "account" && (
        <section className="flex flex-col gap-2.5 border-t border-border pt-3">
          <h3 className="text-app-body font-semibold">
            {t(custom ? "profiles.connection.addressAndKey" : "profiles.connection.key")}
          </h3>
          {custom && (
            <>
              {!claude && (
                <p className="rounded-(--radius-control) border border-border bg-muted/50 px-2.5 py-2 text-app-ui-sm">
                  {t("profiles.connection.responsesHint")}
                </p>
              )}
              <div>
                <div className={cn(hintClass, "mb-1")}>{t("profiles.connection.presets")}</div>
                <div className="flex flex-wrap gap-1.5">
                  {[...presets, undefined].map((value) => (
                    <button
                      key={value ?? "manual"}
                      type="button"
                      aria-pressed={value === draft.preset}
                      onClick={() => draft.choosePreset(value)}
                      className={cn(
                        "rounded-full border border-border px-2.5 py-1 text-app-ui-sm hover:bg-muted",
                        value === draft.preset && "border-ring bg-muted",
                      )}
                    >
                      {value ? presetNames[value] : t("profiles.connection.manual")}
                    </button>
                  ))}
                </div>
              </div>
              <Label
                label={
                  <>
                    {t("profiles.connection.address")}
                    <SettingName>{claude ? "ANTHROPIC_BASE_URL" : "base_url"}</SettingName>
                  </>
                }
              >
                <input
                  value={draft.baseUrl}
                  maxLength={2048}
                  onChange={(event) => draft.setBaseUrl(event.target.value)}
                  onBlur={draft.confirmAddress}
                  spellCheck={false}
                  className={cn(inputClass, "font-mono")}
                  aria-invalid={Boolean(draft.baseUrl && !draft.address)}
                  placeholder={claude ? "https://llm.example.com" : "http://192.168.0.20:8000/v1"}
                />
              </Label>
              {draft.baseUrl && !draft.address && (
                <p className={errorClass}>{t("profiles.connection.errors.address")}</p>
              )}
            </>
          )}
          <div className="flex flex-wrap items-start gap-2.5">
            <div className="min-w-52 flex-1">
              <Label label={t("profiles.connection.key")}>
                <input
                  type="password"
                  value={draft.key ?? ""}
                  maxLength={4096}
                  placeholder={
                    draft.keyPlaceholder ??
                    (custom ? t("profiles.connection.keyOptional") : t("profiles.connection.key"))
                  }
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(
                    inputClass,
                    "font-mono",
                    !draft.keyPlaceholder && "placeholder:font-sans",
                  )}
                  onChange={(event) =>
                    draft.setKey(
                      event.target.value || (draft.keyStatus?.present ? null : undefined),
                    )
                  }
                  aria-invalid={!draft.keyValid}
                />
              </Label>
            </div>
            {custom && claude && (
              <fieldset>
                <legend className={cn(hintClass, "mb-1")}>{t("profiles.connection.auth")}</legend>
                <div className="flex overflow-hidden rounded-(--radius-control) border border-border">
                  {CONNECTION_AUTH.map((auth) => (
                    <button
                      type="button"
                      key={auth}
                      aria-pressed={draft.auth === auth}
                      onClick={() => draft.setAuth(auth)}
                      className={cn(
                        "px-2.5 py-1.5 text-app-ui-sm",
                        draft.auth === auth && "bg-primary text-primary-foreground",
                      )}
                    >
                      {auth === "bearer" ? t("profiles.connection.bearer") : "x-api-key"}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            {(draft.keyPlaceholder || draft.key) && (
              <Button
                type="button"
                className="mt-5"
                variant="ghost"
                size="sm"
                onClick={() => draft.setKey(null)}
              >
                {t("profiles.connection.clearKey")}
              </Button>
            )}
          </div>
          {keysLocked ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className={hintClass}>
                {keychainRefused
                  ? `${t("common:keychain.locked.title")} · ${t("common:keychain.locked.refused")}`
                  : t("common:keychain.locked.profileKeys")}
              </p>
              {!keychainRefused && <OpenKeychainButton />}
            </div>
          ) : (
            <p className={hintClass}>
              {draft.keyStatus?.persistent === false
                ? t("profiles.connection.memoryKey")
                : t("profiles.connection.sealedKey")}
            </p>
          )}
        </section>
      )}

      {custom && <ProfileConnectionModels agent={agent} draft={draft} />}
    </>
  );
}

export function ProfileConnectionAdvanced({
  agent,
  draft,
  children,
}: {
  agent: ChatAgent;
  draft: ProfileConnectionDraft;
  children: ReactNode;
}) {
  const { t } = useTranslation("settings");
  const claude = agent === "claude";
  const custom = draft.method === "custom";
  return (
    <details className="group border-t border-border pt-3">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-app-body font-semibold">
        <ChevronRight
          className="size-3.5 transition-transform group-open:rotate-90"
          aria-hidden="true"
        />
        {t("profiles.connection.advanced")}
        {custom && (
          <span className={cn(hintClass, "font-normal")}>
            {t(`profiles.connection.advancedHint.${agent}`)}
          </span>
        )}
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        {custom && (
          <>
            <Label
              label={t("profiles.connection.headers")}
              hint={draft.headers === null ? t("profiles.connection.headersInvalid") : undefined}
            >
              <textarea
                rows={2}
                value={draft.headersText}
                placeholder="Header-Name: value"
                className={cn(inputClass, "resize-y font-mono")}
                onChange={(event) => draft.setHeadersText(event.target.value)}
              />
            </Label>
            {!claude && (
              <Label
                label={t("profiles.connection.query")}
                hint={t(
                  draft.query === null
                    ? "profiles.connection.queryInvalid"
                    : "profiles.connection.queryHint",
                )}
              >
                <textarea
                  rows={2}
                  value={draft.queryText}
                  placeholder="api-version=value"
                  className={cn(inputClass, "resize-y font-mono")}
                  onChange={(event) => draft.setQueryText(event.target.value)}
                />
              </Label>
            )}
            <div className="grid grid-cols-2 gap-3">
              {claude ? (
                <>
                  <Label label={t("profiles.connection.timeout")}>
                    <NumberField
                      label={t("profiles.connection.timeout")}
                      value={draft.advanced.timeoutMs}
                      onChange={(timeoutMs) => draft.setAdvanced({ ...draft.advanced, timeoutMs })}
                    />
                  </Label>
                  <Label label={t("profiles.connection.outputTokens")}>
                    <NumberField
                      label={t("profiles.connection.outputTokens")}
                      value={draft.advanced.maxOutputTokens}
                      onChange={(maxOutputTokens) =>
                        draft.setAdvanced({ ...draft.advanced, maxOutputTokens })
                      }
                    />
                  </Label>
                </>
              ) : (
                <>
                  <Label label={t("profiles.connection.retries")}>
                    <NumberField
                      label={t("profiles.connection.retries")}
                      value={draft.advanced.retries}
                      min={0}
                      onChange={(retries) => draft.setAdvanced({ ...draft.advanced, retries })}
                    />
                  </Label>
                  <Label label={t("profiles.connection.streamTimeout")}>
                    <NumberField
                      label={t("profiles.connection.streamTimeout")}
                      value={draft.advanced.streamIdleTimeoutMs}
                      onChange={(streamIdleTimeoutMs) =>
                        draft.setAdvanced({ ...draft.advanced, streamIdleTimeoutMs })
                      }
                    />
                  </Label>
                </>
              )}
            </div>
            {claude && (
              <label className={cn(hintClass, "flex items-center gap-2")}>
                <input
                  type="checkbox"
                  checked={draft.advanced.disableExperimentalBetas ?? false}
                  onChange={(event) =>
                    draft.setAdvanced({
                      ...draft.advanced,
                      disableExperimentalBetas: event.target.checked,
                    })
                  }
                />
                {t("profiles.connection.disableBetas")}
              </label>
            )}
          </>
        )}
        {children}
        {draft.method !== "account" && (
          <p className={hintClass}>{t("profiles.connection.envPriority")}</p>
        )}
      </div>
    </details>
  );
}

export function ProfileConnectionTest({ draft }: { draft: ProfileConnectionDraft }) {
  const { t } = useTranslation("settings");
  if (draft.method !== "custom") return null;
  const result = draft.testResult;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        type="button"
        onClick={() => void draft.test()}
        disabled={!draft.canTest || draft.testing}
        title={t("profiles.connection.testHint")}
      >
        {draft.testing ? t("profiles.connection.testing") : t("profiles.connection.test")}
      </Button>
      {result && (
        <span role="status" className={result.ok ? successClass : errorClass}>
          {result.ok
            ? t("profiles.connection.tested", { ms: result.ms, model: draft.defaultModel })
            : t(`profiles.connection.errors.${result.reason}`, { model: draft.defaultModel })}
          {!result.ok && result.status ? ` · HTTP ${result.status}` : ""}
        </span>
      )}
    </div>
  );
}
