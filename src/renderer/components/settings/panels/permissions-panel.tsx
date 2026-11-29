import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RemoteAgentsPolicy } from "../../../../shared/types/app-state";
import { shortId } from "../../../../shared/util/short-id";
import { ipcCallResult } from "../../../ipc/client";
import type { CallReturn } from "../../../ipc/types";
import { useRemoteAccount } from "../../../services/remote/account";
import { useAgentCliStore } from "../../../state/stores/agent-cli";
import { useTabsStore } from "../../../state/stores/tabs";
import { useWorkspacesStore } from "../../../state/stores/workspaces";
import { Button } from "../../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { SettingsGroup, SettingsPage, SettingsRow, SettingsSwitch } from "../section";
import { SegmentedControl } from "../segmented-control";

type Grants = CallReturn<"cli", "workspaceGrants">;

const SUBGROUP_CLASS = "flex flex-col gap-2";
const SUBGROUP_TITLE_CLASS = "text-app-ui-sm text-foreground";
const NOTE_CLASS = "text-app-ui-sm text-muted-foreground";

export function PermissionsPanel() {
  const signedIn = useRemoteAccount()?.status === "signed-in";
  return (
    <SettingsPage>
      <LocalAgentsGroup />
      <OtherDevicesGroup signedIn={signedIn} />
    </SettingsPage>
  );
}

function LocalAgentsGroup() {
  const { t } = useTranslation("settings");
  const enabled = useAgentCliStore((s) => s.enabled);
  const policy = useAgentCliStore((s) => s.crossWorkspace);
  const setLocal = useAgentCliStore((s) => s.set);
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const tabs = useTabsStore((s) => s.byWorkspace);
  const [grants, setGrants] = useState<Grants | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [workspaceId, setWorkspaceId] = useState("");
  const asks = enabled && policy === "ask";
  const options = grants && workspaces.filter((w) => !w.task && !grants.preallowed.includes(w.id));
  const workspaceName = (id: string) =>
    workspaces.find((workspace) => workspace.id === id)?.name ?? shortId(id);
  const callerName = (workspace: string, tab: string) =>
    [workspaceName(workspace), tabs[workspace]?.[tab]?.title, shortId(tab)]
      .filter(Boolean)
      .join(" · ");
  const label = t("agentCli.crossWorkspace.label");

  const load = useCallback(async (signal?: AbortSignal) => {
    const result = await ipcCallResult("cli", "workspaceGrants", undefined, { signal }).catch(
      () => undefined,
    );
    if (signal?.aborted) return;
    if (result?.ok) setGrants(result.value);
    else setFailed(true);
  }, []);

  useEffect(() => {
    if (busy || !asks) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      await load(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(refresh, 2_000);
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [busy, asks, load]);

  async function update(action: () => Promise<{ ok: boolean }>) {
    setBusy(true);
    try {
      const result = await action();
      setFailed(!result.ok);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  function setPreallowed(id: string, allowed: boolean) {
    void update(async () => {
      const result = await ipcCallResult("cli", "setWorkspaceGrant", { workspaceId: id, allowed });
      if (result.ok && allowed) setWorkspaceId("");
      return result;
    });
  }

  return (
    <SettingsGroup title={t("agentCli.crossWorkspace.localAgents")}>
      <SettingsSwitch
        label={t("agentCli.enabled.label")}
        description={t("agentCli.enabled.description")}
        checked={enabled}
        onChange={(next) => {
          setLocal({ enabled: next });
          void ipcCallResult("appState", "set", { cliEnabled: next });
        }}
      />
      <SettingsRow label={label} description={t("agentCli.crossWorkspace.description")}>
        <SegmentedControl
          options={(["allow", "ask", "deny"] as const).map((value) => ({
            value,
            label: t(`agentCli.crossWorkspace.${value}`),
          }))}
          value={policy}
          onChange={(next) =>
            void update(async () => {
              const result = await ipcCallResult("appState", "set", { cliCrossWorkspace: next });
              if (result.ok) setLocal({ crossWorkspace: next });
              return result;
            })
          }
          label={label}
          disabled={!enabled || busy}
        />
      </SettingsRow>

      {asks && (
        <div className={SUBGROUP_CLASS} data-testid="permissions-preallowed">
          <div className="flex flex-col gap-0.5">
            <h4 className={SUBGROUP_TITLE_CLASS}>{t("agentCli.crossWorkspace.preallowed")}</h4>
            <p className={NOTE_CLASS}>{t("agentCli.crossWorkspace.preallowedDescription")}</p>
          </div>
          {options && options.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={workspaceId} onValueChange={setWorkspaceId} disabled={busy}>
                <SelectTrigger ariaLabel={t("agentCli.crossWorkspace.choose")}>
                  <SelectValue placeholder={t("agentCli.crossWorkspace.choose")} />
                </SelectTrigger>
                <SelectContent>
                  {options.map((workspace) => (
                    <SelectItem key={workspace.id} value={workspace.id}>
                      {workspace.name} · {workspace.rootPath}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !options.some(({ id }) => id === workspaceId)}
                onClick={() => setPreallowed(workspaceId, true)}
              >
                {t("agentCli.crossWorkspace.add")}
              </Button>
            </div>
          )}
          {grants?.preallowed.map((id) => (
            <SettingsRow
              key={id}
              label={workspaceName(id)}
              description={workspaces.find((workspace) => workspace.id === id)?.rootPath}
            >
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setPreallowed(id, false)}
              >
                {t("agentCli.crossWorkspace.revoke")}
              </Button>
            </SettingsRow>
          ))}
          {grants?.preallowed.length === 0 && <EmptyGrants />}
        </div>
      )}

      {asks && (
        <div className={SUBGROUP_CLASS} data-testid="permissions-sessions">
          <div className="flex flex-col gap-0.5">
            <h4 className={SUBGROUP_TITLE_CLASS}>{t("agentCli.crossWorkspace.sessions")}</h4>
            <p className={NOTE_CLASS}>{t("agentCli.crossWorkspace.sessionsDescription")}</p>
          </div>
          {grants?.sessions.map(({ id, workspaceId: target, fromWorkspaceId, fromTabId }) => (
            <SettingsRow
              key={id}
              label={workspaceName(target)}
              description={callerName(fromWorkspaceId, fromTabId)}
            >
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void update(() => ipcCallResult("cli", "revokeSessionGrant", { id }))
                }
              >
                {t("agentCli.crossWorkspace.revoke")}
              </Button>
            </SettingsRow>
          ))}
          {grants?.sessions.length === 0 && <EmptyGrants />}
        </div>
      )}

      {failed && (
        <p role="alert" className="text-app-ui-sm text-destructive">
          {t("agentCli.crossWorkspace.saveFailed")}
        </p>
      )}
    </SettingsGroup>
  );
}

function EmptyGrants() {
  const { t } = useTranslation("settings");
  return <p className={NOTE_CLASS}>{t("agentCli.crossWorkspace.empty")}</p>;
}

type Gate = "allow" | "deny";

function useRemoteSetting<Value>(
  read: () => Promise<{ ok: true; value: Value } | { ok: false }>,
  enabled: boolean,
): [Value | null, (next: Value) => void] {
  const [value, setValue] = useState<Value | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `read` is a fresh closure over a fixed call
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void read().then((result) => {
      if (live && result.ok) setValue(result.value);
    });
    return () => {
      live = false;
    };
  }, [enabled]);
  return [value, setValue];
}

function OtherDevicesGroup({ signedIn }: { signedIn: boolean }) {
  const { t } = useTranslation("settings");
  const [control, setControl] = useRemoteSetting(
    () => ipcCallResult("remote", "allowControl", undefined),
    signedIn,
  );
  const [terminal, setTerminal] = useRemoteSetting(
    () => ipcCallResult("remote", "allowTerminal", undefined),
    signedIn,
  );
  const [agents, setAgents] = useRemoteSetting<RemoteAgentsPolicy>(
    () => ipcCallResult("remote", "agentsPolicy", undefined),
    signedIn,
  );
  const title = t("remote.controlTitle");

  if (!signedIn) {
    return (
      <SettingsGroup title={title}>
        <p className={NOTE_CLASS}>{t("remote.controlSignedOut")}</p>
      </SettingsGroup>
    );
  }

  const gate = (
    key: "control" | "terminal",
    allowed: boolean | null,
    change: (next: boolean) => void,
  ) => {
    const label = t(`remote.${key}.label`);
    return (
      <SettingsRow label={label} description={t(`remote.${key}.description`)}>
        <SegmentedControl<Gate>
          options={(["allow", "deny"] as const).map((value) => ({
            value,
            label: t(`remote.${key}.${value}`),
          }))}
          value={allowed ? "allow" : "deny"}
          onChange={(next) => change(next === "allow")}
          label={label}
          disabled={allowed === null}
        />
      </SettingsRow>
    );
  };
  const agentsLabel = t("remote.agents.label");

  return (
    <SettingsGroup title={title}>
      {gate("control", control, (next) => {
        setControl(next);
        void ipcCallResult("remote", "setAllowControl", { allowed: next });
      })}
      {gate("terminal", terminal, (next) => {
        setTerminal(next);
        void ipcCallResult("remote", "setAllowTerminal", { allowed: next });
      })}
      <SettingsRow label={agentsLabel} description={t("remote.agents.description")}>
        <SegmentedControl
          options={(["allow", "ask", "deny"] as const).map((value) => ({
            value,
            label: t(`remote.agents.${value}`),
          }))}
          value={agents ?? "ask"}
          onChange={(next) => {
            setAgents(next);
            void ipcCallResult("remote", "setAgentsPolicy", { policy: next });
          }}
          label={agentsLabel}
          disabled={agents === null || (control === false && terminal === false)}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}
