import { Plus, X } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import {
  CONNECTION_REASONING,
  type ConnectionModel,
} from "../../../../shared/agent-profiles/connection";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { Button } from "../../ui/button";
import {
  errorClass,
  hintClass,
  inputClass,
  Label,
  NumberField,
  successClass,
} from "./profile-connection-fields";
import type { ProfileConnectionDraft } from "./use-profile-connection";

export function ProfileConnectionModels({
  agent,
  draft,
}: {
  agent: ChatAgent;
  draft: ProfileConnectionDraft;
}) {
  const { t } = useTranslation("settings");
  const group = useId();
  const models = draft.discovery?.ok ? draft.discovery.models : [];
  const claude = agent === "claude";
  const grid = cn(
    "grid items-center gap-1.5",
    claude
      ? "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem_3rem_1.5rem]"
      : "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5.5rem_7rem_3rem_1.5rem]",
  );
  return (
    <section className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-app-body font-semibold">{t("profiles.connection.models")}</h3>
        {models.length > 0 && (
          <span className={successClass}>
            {t("profiles.connection.found", { count: models.length })}
          </span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={!draft.address || draft.looking}
          onClick={draft.findModels}
        >
          {draft.looking
            ? t("profiles.connection.looking")
            : draft.discovery
              ? t("profiles.connection.findAgain")
              : t("profiles.connection.find")}
        </Button>
      </div>
      <p className={hintClass}>{t("profiles.connection.localCheck")}</p>
      {draft.discovery && models.length === 0 && (
        <p role="status" className={hintClass}>
          {draft.isLocal && !draft.discovery.ok && draft.discovery.reason === "network"
            ? t("profiles.connection.notRunning")
            : !draft.discovery.ok && draft.discovery.reason === "auth"
              ? t("profiles.connection.errors.auth")
              : t("profiles.connection.noModels")}
        </p>
      )}
      {draft.isLocal && models.length > 1 && (
        <div className="app-scrollbar max-h-36 overflow-auto rounded-(--radius-control) border border-dashed border-border p-2">
          {models.map((model) => (
            <label key={model.id} className="flex items-center gap-2 py-0.5 text-app-ui-sm">
              <input
                type="checkbox"
                checked={draft.rows.some(({ id }) => id === model.id)}
                onChange={() => draft.toggleDiscovered(model)}
              />
              <span className="min-w-0 truncate font-mono" title={model.id}>
                {model.id}
              </span>
              {model.bytes !== undefined && (
                <span className={cn(hintClass, "ml-auto shrink-0")}>
                  {t("profiles.connection.gigabytes", { size: (model.bytes / 1e9).toFixed(1) })}
                </span>
              )}
            </label>
          ))}
        </div>
      )}
      <div aria-hidden="true" className={cn(grid, hintClass)}>
        <span>{t("profiles.connection.modelId")}</span>
        <span>{t("profiles.connection.label")}</span>
        {!claude && <span>{t("profiles.connection.context")}</span>}
        <span>{t("profiles.connection.reasoning")}</span>
        <span className="text-center">{t("profiles.connection.default")}</span>
        <span />
      </div>
      <datalist id={group}>
        {models.map(({ id, label }) => (
          <option key={id} value={id} label={label} />
        ))}
      </datalist>
      {draft.rows.map((row) => (
        <div key={row.rowId} className={grid}>
          <input
            aria-label={t("profiles.connection.modelId")}
            value={row.id}
            maxLength={256}
            list={group}
            spellCheck={false}
            onChange={(event) => draft.updateModel(row.rowId, { id: event.target.value })}
            className={cn(inputClass, "font-mono")}
          />
          <input
            aria-label={t("profiles.connection.label")}
            value={row.label ?? ""}
            maxLength={128}
            spellCheck={false}
            onChange={(event) => draft.updateModel(row.rowId, { label: event.target.value })}
            className={inputClass}
          />
          {!claude && (
            <NumberField
              label={t("profiles.connection.context")}
              value={row.contextWindow}
              placeholder="131072"
              onChange={(value) => draft.updateModel(row.rowId, { contextWindow: value })}
            />
          )}
          <select
            aria-label={t("profiles.connection.reasoning")}
            value={row.reasoning ?? (claude ? "auto" : "none")}
            className={cn(inputClass, "px-1")}
            onChange={(event) => {
              const value = event.target.value;
              draft.updateModel(row.rowId, {
                reasoning:
                  claude && value === "auto" ? undefined : (value as ConnectionModel["reasoning"]),
              });
            }}
          >
            {claude && <option value="auto">{t("profiles.connection.effort.auto")}</option>}
            {CONNECTION_REASONING.map((value) => (
              <option key={value} value={value}>
                {t(`profiles.connection.effort.${value}`)}
              </option>
            ))}
          </select>
          <input
            type="radio"
            name={`${group}-default`}
            aria-label={t("profiles.connection.default")}
            className="mx-auto size-4"
            checked={row.rowId === draft.defaultRowId}
            onChange={() => draft.setDefaultRowId(row.rowId)}
          />
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground"
            aria-label={t("profiles.connection.removeModel")}
            onClick={() => draft.removeModel(row.rowId)}
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
      {draft.reasoningModelIdError && (
        <p className={errorClass}>{t("profiles.connection.errors.reasoningModelId")}</p>
      )}
      <p className={hintClass}>
        {t(
          claude ? "profiles.connection.reasoningHintClaude" : "profiles.connection.reasoningHint",
        )}
      </p>
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        type="button"
        disabled={draft.rows.length >= 128}
        onClick={draft.addModel}
      >
        <Plus />
        {t("profiles.connection.addModel")}
      </Button>
      {claude && (
        <div className="grid grid-cols-2 gap-3">
          <Label
            label={t("profiles.connection.lightModel")}
            hint={t("profiles.connection.lightHint")}
          >
            <select
              value={draft.lightRowId ?? ""}
              onChange={(event) => draft.setLightRowId(event.target.value || undefined)}
              className={inputClass}
            >
              <option value="">{t("profiles.connection.default")}</option>
              {draft.rows
                .filter(({ id }) => id.trim())
                .map((row) => (
                  <option key={row.rowId} value={row.rowId}>
                    {row.label || row.id}
                  </option>
                ))}
            </select>
          </Label>
          <Label
            label={t("profiles.connection.context")}
            hint={t("profiles.connection.contextHint")}
          >
            <NumberField
              label={t("profiles.connection.context")}
              value={draft.contextWindow}
              onChange={draft.setContextWindow}
              placeholder="1000000"
            />
          </Label>
        </div>
      )}
    </section>
  );
}
