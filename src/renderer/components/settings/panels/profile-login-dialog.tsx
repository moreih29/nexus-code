import { Check, CircleAlert, Loader2 } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import { isDefaultProfileId, profilesOf } from "../../../../shared/agent-profiles/profiles";
import type { AgentProfileStatus } from "../../../../shared/agent-profiles/status";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { ipcCallResult, ipcListen, unwrapIpcResult } from "../../../ipc/client";
import { statusSummary, useProfileStatusStore } from "../../../services/agent-profiles/status";
import { tildePath, useAgentProfilesStore } from "../../../state/stores/agent-profiles";
import { isWindows } from "../../../utils/platform";
import { profileName } from "../../agent-profiles/profile-badge";
import { Button } from "../../ui/button";
import { Dialog } from "../../ui/dialog";
import { DialogHeader } from "../../ui/dialog-header";
import { twinOf } from "./agent-profiles-panel";

import { inputClass } from "./profile-dialog";

type Prepared = { dir: string; linked: string[]; failed: string[] };

function Linkified({ text }: { text: string }) {
  const parts = text.split(/(https:\/\/[^\s"'<>]+)/g);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith("https://") ? (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts are fixed for a text
            key={i}
            type="button"
            className="break-all text-left text-[var(--state-info-fg)] underline underline-offset-2"
            onClick={() => void ipcCallResult("agentProfiles", "openUrl", { url: part })}
          >
            {part}
          </button>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts are fixed for a text
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

function Step({ state, children }: { state: "done" | "busy" | "failed"; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
        {state === "done" && (
          <Check className="size-3.5 text-[var(--state-success-fg)]" aria-hidden="true" />
        )}
        {state === "busy" && (
          <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
        )}
        {state === "failed" && (
          <CircleAlert className="size-3.5 text-[var(--state-error-fg)]" aria-hidden="true" />
        )}
      </span>
      <div className="min-w-0 flex-1 text-app-body">{children}</div>
    </div>
  );
}

export function useProfileLogin(
  profileId: string,
  round: number,
  refresh: (profileId: string) => Promise<AgentProfileStatus | undefined>,
) {
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [login, setLogin] = useState<{ id: string; command: string } | null>(null);
  const [output, setOutput] = useState("");
  const [exit, setExit] = useState<{ code: number | null } | null>(null);
  const [status, setStatus] = useState<AgentProfileStatus | undefined>(undefined);
  const [already, setAlready] = useState(false);
  const loginRef = useRef<string | null>(null);

  useEffect(() => {
    const offOut = ipcListen("agentProfiles", "loginOutput", ({ id, text }) => {
      if (id === loginRef.current) setOutput((prev) => (prev + text).slice(-20_000));
    });
    const offExit = ipcListen("agentProfiles", "loginExit", ({ id, code }) => {
      if (id !== loginRef.current) return;
      setExit({ code });
      void refresh(profileId).then(setStatus);
    });
    return () => {
      offOut();
      offExit();
      if (loginRef.current)
        void ipcCallResult("agentProfiles", "loginCancel", { id: loginRef.current });
    };
  }, [profileId, refresh]);

  useEffect(() => {
    let live = true;
    loginRef.current = null;
    setLogin(null);
    setOutput("");
    setExit(null);
    setStatus(undefined);
    setError(null);
    void (async () => {
      try {
        const ready = unwrapIpcResult(
          await ipcCallResult("agentProfiles", "prepare", { profileId }),
        );
        if (!live) return;
        setPrepared(ready);
        if (round === 0) {
          const current = await refresh(profileId);
          if (!live) return;
          if (current?.state === "signed-in") {
            setStatus(current);
            setAlready(true);
            return;
          }
        }
        setAlready(false);
        const started = unwrapIpcResult(
          await ipcCallResult("agentProfiles", "loginStart", { profileId }),
        );
        if (!live) {
          void ipcCallResult("agentProfiles", "loginCancel", { id: started.id });
          return;
        }
        loginRef.current = started.id;
        setLogin(started);
      } catch (err) {
        if (live) setError((err as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [profileId, round, refresh]);
  return { prepared, error, login, output, exit, status, already, loginRef };
}

export function LoginDialog({
  profileId,
  agent,
  again = false,
  onClose,
}: {
  profileId: string;
  agent: ChatAgent;
  again?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const config = useAgentProfilesStore((s) => s.config);
  const profiles = useMemo(() => profilesOf(config, agent), [config, agent]);
  const profile = profiles.find((p) => p.id === profileId);
  const statuses = useProfileStatusStore((s) => s.byId);
  const refresh = useProfileStatusStore((s) => s.refresh);
  const [round, setRound] = useState(again ? 1 : 0);
  const [code, setCode] = useState("");
  const { prepared, error, login, output, exit, status, already, loginRef } = useProfileLogin(
    profileId,
    round,
    refresh,
  );

  if (!profile) return null;
  const name = profileName(profile, t);
  const running = login !== null && exit === null && !error;
  const signedIn = status?.state === "signed-in" ? status : null;
  const twin = signedIn
    ? twinOf(agent, profile, profiles, { ...statuses, [profile.id]: { status } })
    : undefined;
  const loginState: "done" | "busy" | "failed" = signedIn
    ? "done"
    : exit !== null || error
      ? "failed"
      : "busy";

  const sendCode = (e: FormEvent) => {
    e.preventDefault();
    if (!login || code.trim() === "") return;
    void ipcCallResult("agentProfiles", "loginInput", { id: login.id, text: code.trim() });
    setCode("");
  };

  const close = () => {
    if (running && login) void ipcCallResult("agentProfiles", "loginCancel", { id: login.id });
    loginRef.current = null;
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()} size="lg">
      <DialogHeader title={t("profiles.loginDialog.title", { name })} />
      <div className="mt-3 flex flex-col gap-2.5" data-testid="profile-login">
        {!isDefaultProfileId(profile.id) && (
          <Step state={prepared ? "done" : error ? "failed" : "busy"}>
            {t("profiles.loginDialog.folder")}{" "}
            <span className="font-mono text-app-ui-sm text-muted-foreground">
              {tildePath(profile.dir)}
            </span>
          </Step>
        )}
        {prepared && prepared.linked.length + prepared.failed.length > 0 && (
          <Step state={prepared.failed.length > 0 ? "failed" : "done"}>
            {t("profiles.loginDialog.linked", { count: prepared.linked.length })}
            {prepared.failed.length > 0 && (
              <span className="ml-2 text-app-ui-sm text-[var(--state-error-fg)]">
                {t("profiles.loginDialog.linkFailed", { names: prepared.failed.join(", ") })}
              </span>
            )}
          </Step>
        )}
        <Step state={loginState}>
          <div className="flex flex-col gap-1.5">
            <span>
              {running ? t("profiles.loginDialog.waiting") : t("profiles.loginDialog.signIn")}
            </span>
            {(login || error) && (
              <pre className="app-scrollbar max-h-48 overflow-auto whitespace-pre-wrap rounded-(--radius-control) border border-border bg-muted/40 px-2 py-1.5 font-mono text-app-micro text-muted-foreground">
                {login && (
                  <span className="text-foreground">
                    {isWindows() ? ">" : "$"} {login.command}
                    {"\n"}
                  </span>
                )}
                <Linkified text={output} />
                {error && <span className="text-[var(--state-error-fg)]">{error}</span>}
              </pre>
            )}
            {running && agent === "claude" && (
              <form onSubmit={sendCode} className="flex gap-2">
                <input
                  type="text"
                  value={code}
                  spellCheck={false}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={t("profiles.loginDialog.codePlaceholder")}
                  className={cn(inputClass, "font-mono")}
                />
                <Button type="submit" variant="outline" size="sm" disabled={code.trim() === ""}>
                  {t("profiles.loginDialog.send")}
                </Button>
              </form>
            )}
          </div>
        </Step>

        {signedIn && (
          <div className="flex flex-col gap-1 rounded-(--radius-control) border border-border px-3 py-2">
            <span className="text-app-body text-foreground">
              {t(already ? "profiles.loginDialog.already" : "profiles.loginDialog.done", {
                who: statusSummary(agent, signedIn, {
                  personal: t("profiles.status.personalOrg"),
                  apiKey: t("profiles.status.apiKey"),
                  signedIn: t("profiles.status.signedIn"),
                }).text,
              })}
            </span>
            {signedIn.orgName && (
              <span className="text-app-ui-sm text-muted-foreground">{signedIn.orgName}</span>
            )}
            {twin && (
              <span className="text-app-ui-sm text-[var(--state-warning-fg)]">
                {agent === "claude"
                  ? t("profiles.loginDialog.sameOrg", { name: profileName(twin, t) })
                  : t("profiles.loginDialog.sameAccount", { name: profileName(twin, t) })}
              </span>
            )}
          </div>
        )}
        {exit !== null && !signedIn && status !== undefined && (
          <p className="text-app-ui-sm text-[var(--state-error-fg)]">
            {t("profiles.loginDialog.failed")}
          </p>
        )}

        <div className="mt-1 flex justify-end gap-2">
          {(exit !== null || error || already) && (
            <Button variant="outline" size="sm" onClick={() => setRound((n) => n + 1)}>
              {t("profiles.loginDialog.retry")}
            </Button>
          )}
          <Button size="sm" variant={running ? "ghost" : "default"} onClick={close}>
            {running ? t("profiles.loginDialog.cancel") : t("profiles.loginDialog.close")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
