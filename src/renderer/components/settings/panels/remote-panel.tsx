import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import { PUSH_VERSION } from "../../../../../packages/remote-protocol/src/push";
import type { AccountKeyState } from "../../../../shared/remote/account";
import {
  type RemoteAccountState,
  SIGN_IN_HELP_FAILURES,
  SIGN_IN_PROVIDERS,
  type SignInProvider,
} from "../../../../shared/remote/account";
import { SERVER } from "../../../../shared/remote/server";
import { siteUrl } from "../../../../shared/site";
import type { PhonePushPolicy } from "../../../../shared/types/app-state";
import { ipcCallResult } from "../../../ipc/client";
import { useRemoteAccount } from "../../../services/remote/account";
import { useRemoteRoom, useShownRoom } from "../../../services/remote/room";
import { KeychainLockedRow, useKeychainLocked } from "../../keychain/keychain-locked";
import { Button } from "../../ui/button";
import { showConfirmDialog } from "../../ui/confirm-dialog";
import { SettingsGroup, SettingsPage, SettingsRow } from "../section";
import { SegmentedControl } from "../segmented-control";
import { asksPassword, DevicesGroup } from "./remote-devices-group";
import { AccountKeyGroup, keyFailureText, useAccountKey } from "./remote-key-group";
import { OutdatedGroup } from "./remote-outdated";
import { PasswordDialog, type PasswordRequest } from "./remote-password-dialog";
import { VoiceGroup } from "./remote-voice-group";
import { SignInButton } from "./sign-in-buttons";
import { SignInNotice } from "./sign-in-notice";

function useSignIns(ask: boolean): {
  providers: readonly string[];
  unreachable: boolean;
  retry: () => void;
} {
  const [providers, setProviders] = useState<readonly string[]>([]);
  const [unreachable, setUnreachable] = useState(false);
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` asks again
  useEffect(() => {
    if (!ask) return;
    let live = true;
    void ipcCallResult("remote", "serverInfo", undefined)
      .catch(() => null)
      .then((result) => {
        if (!live) return;
        setUnreachable(!result?.ok);
        if (result?.ok) setProviders(result.value.signIn);
      });
    return () => {
      live = false;
    };
  }, [ask, round]);
  return {
    providers,
    unreachable,
    retry: () => setRound((r) => r + 1),
  };
}

export function RemotePanel() {
  const { t } = useTranslation("settings");
  const state = useRemoteAccount();
  const key = useAccountKey();
  const room = useShownRoom(useRemoteRoom());
  const locked = useKeychainLocked("remote");
  const signIns = useSignIns(state?.status === "signed-out" && !locked);
  if (!state) return null;
  return (
    <SettingsPage>
      {room?.status === "outdated" && <OutdatedGroup />}
      {locked && state.status !== "signed-in" ? (
        <SettingsGroup title={t("remote.account.title")}>
          <KeychainLockedRow item="remote" />
        </SettingsGroup>
      ) : (
        <AccountGroup
          state={state}
          signIns={signIns.providers}
          unreachable={signIns.unreachable}
          onRetry={signIns.retry}
        />
      )}
      {state.status === "signed-in" && key && <AccountKeyGroup state={key} />}
      {state.status === "signed-in" && <PhonePushPolicyRow />}
      {state.status === "signed-in" && (
        <DevicesGroup thisDevice={state.device.id} room={room} keyState={key} />
      )}
      {state.status === "signed-in" && <VoiceGroup />}
      {state.status === "signed-in" && <DeleteAccountGroup keyState={key} />}
    </SettingsPage>
  );
}

export function AccountGroup({
  state,
  signIns = [],
  unreachable = false,
  onRetry,
}: {
  state: RemoteAccountState;
  signIns?: readonly string[];
  unreachable?: boolean;
  onRetry?: () => void;
}) {
  const { t, i18n } = useTranslation("settings");
  const signIn = (provider?: SignInProvider) =>
    void ipcCallResult("remote", "signIn", provider ? { provider } : undefined);
  const cancel = () => void ipcCallResult("remote", "cancelSignIn", undefined);
  const signOut = () => void ipcCallResult("remote", "signOut", undefined);
  const offered = SIGN_IN_PROVIDERS.filter((provider) => signIns.includes(provider));
  const providers: readonly SignInProvider[] = offered.length > 0 ? offered : ["google"];
  const failure =
    state.status === "signed-out" && state.failure && state.failure !== "cancelled"
      ? state.failure
      : unreachable
        ? "unreachable"
        : undefined;
  const signInHelp = siteUrl("signIn", i18n.language);
  const noticeActions = [
    failure === "pending_approval" && (
      <Button key="check" variant="outline" size="sm" onClick={() => signIn()}>
        {t("remote.account.checkAgain")}
      </Button>
    ),
    failure === "suspended" && (
      <Button key="support" variant="outline" size="sm" asChild>
        <a href={signInHelp} target="_blank" rel="noopener noreferrer">
          {t("remote.account.openSupportPage")}
        </a>
      </Button>
    ),
    failure !== undefined && SIGN_IN_HELP_FAILURES.includes(failure) && (
      <Button key="help" variant="link" size="sm" className="px-0" asChild>
        <a href={signInHelp} target="_blank" rel="noopener noreferrer">
          {t("remote.account.learnMore")}
        </a>
      </Button>
    ),
    unreachable && onRetry && (
      <Button key="retry" variant="outline" size="sm" onClick={onRetry}>
        {t("remote.account.retry")}
      </Button>
    ),
  ].filter(Boolean);

  return (
    <SettingsGroup
      title={t("remote.account.title")}
      description={state.status === "signed-in" ? undefined : t("remote.account.description")}
    >
      {state.status === "signed-in" ? (
        <SettingsRow label={state.user.name || state.user.email} description={state.user.email}>
          <Button variant="outline" size="sm" onClick={signOut}>
            {t("remote.account.signOut")}
          </Button>
        </SettingsRow>
      ) : state.status === "signing-in" ? (
        <SettingsRow label={t("remote.account.signingIn")}>
          <Button variant="outline" size="sm" onClick={cancel}>
            {t("remote.account.cancel")}
          </Button>
        </SettingsRow>
      ) : (
        <>
          {failure && (
            <SignInNotice
              failure={failure}
              provider={state.status === "signed-out" ? state.provider : undefined}
              actions={noticeActions.length > 0 ? noticeActions : undefined}
            />
          )}
          <div
            data-testid="sign-in-buttons"
            className={cn(
              "gap-2",
              providers.includes("apple") ? "grid w-fit max-w-full" : "flex flex-wrap items-center",
            )}
          >
            {providers.map((provider) => (
              <SignInButton key={provider} provider={provider} onClick={() => signIn(provider)} />
            ))}
          </div>
        </>
      )}
      {state.server !== SERVER && (
        <p className="text-app-micro text-muted-foreground">
          {t("remote.account.server", { server: state.server })}
        </p>
      )}
    </SettingsGroup>
  );
}

function PhonePushPolicyRow() {
  const { t } = useTranslation("settings");
  const [policy, setPolicy] = useState<PhonePushPolicy | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.all([
      ipcCallResult("remote", "serverInfo", undefined),
      ipcCallResult("remote", "phonePushPolicy", undefined),
    ])
      .then(([server, setting]) => {
        if (live && server.ok && server.value.push?.version === PUSH_VERSION && setting.ok) {
          setPolicy(setting.value);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  if (policy === null) return null;
  const label = t("remote.phonePush.label");
  return (
    <SettingsGroup>
      <SettingsRow
        label={label}
        description={<span className="break-keep">{t("remote.phonePush.description")}</span>}
      >
        <SegmentedControl
          label={label}
          options={(["away", "always", "off"] as const).map((value) => ({
            value,
            label: t(`remote.phonePush.${value}`),
          }))}
          value={policy}
          disabled={saving}
          onChange={(next) => {
            setSaving(true);
            void ipcCallResult("remote", "setPhonePushPolicy", { policy: next })
              .then((result) => {
                if (result.ok) setPolicy(result.value);
              })
              .catch(() => {})
              .finally(() => setSaving(false));
          }}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}

export function DeleteAccountGroup({ keyState }: { keyState: AccountKeyState | null }) {
  const { t } = useTranslation("settings");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [passwordRequest, setPasswordRequest] = useState<PasswordRequest | null>(null);
  const remove = async () => {
    if (asksPassword(keyState)) {
      setPasswordRequest({
        title: t("remote.delete.confirm.title"),
        description: t("remote.delete.confirm.descriptionPassword"),
        confirmLabel: t("remote.delete.confirm.confirm"),
        destructive: true,
        run: async (password) => {
          const result = await ipcCallResult("remote", "deleteAccount", { password });
          if (result.ok || result.kind === "session-expired") return null;
          return result.kind === "unavailable"
            ? t("remote.delete.failed")
            : keyFailureText(t, result.kind);
        },
      });
      return;
    }
    const ok = await showConfirmDialog({
      title: t("remote.delete.confirm.title"),
      description: t("remote.delete.confirm.description"),
      confirmLabel: t("remote.delete.confirm.confirm"),
      variant: "destructive",
    });
    if (!ok) return;
    setBusy(true);
    setError(false);
    const result = await ipcCallResult("remote", "deleteAccount", undefined).catch(() => null);
    setBusy(false);
    if (result === null || (!result.ok && result.kind !== "session-expired")) setError(true);
  };
  return (
    <SettingsGroup>
      <SettingsRow
        label={t("remote.delete.label")}
        description={
          error ? (
            <span className="text-destructive" role="alert">
              {t("remote.delete.failed")}
            </span>
          ) : (
            t("remote.delete.description")
          )
        }
      >
        <Button variant="destructive" size="sm" onClick={() => void remove()} disabled={busy}>
          {t("remote.delete.button")}
        </Button>
      </SettingsRow>
      <PasswordDialog request={passwordRequest} onClose={() => setPasswordRequest(null)} />
    </SettingsGroup>
  );
}
