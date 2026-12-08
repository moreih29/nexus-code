import { Pencil, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import type { AccountKeyState } from "../../../../shared/remote/account";
import {
  deviceLabel,
  MAX_DEVICE_ALIAS,
  type RemoteDeviceInfo,
} from "../../../../shared/remote/account";
import type { RoomState } from "../../../../shared/remote/room";
import { cutText } from "../../../../shared/util/cut-text";
import { ipcCallResult } from "../../../ipc/client";
import { dateTimeFormat } from "../../../utils/intl-format";
import { showConfirmDialog } from "../../ui/confirm-dialog";
import { PromptDialog } from "../../ui/prompt-dialog";
import { SettingsGroup } from "../section";
import { keyFailureText } from "./remote-key-group";
import { PasswordDialog, type PasswordRequest } from "./remote-password-dialog";

const iconButtonClass = cn(
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center",
  "rounded-(--radius-control) text-muted-foreground transition-colors",
  "hover:bg-[var(--state-hover-bg)] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
  "disabled:pointer-events-none disabled:opacity-40",
);

const tagClass =
  "shrink-0 rounded-(--radius-pill) border border-border px-1.5 text-app-micro text-muted-foreground";

const PLATFORMS: Record<string, string> = {
  darwin: "macOS",
  win32: "Windows",
  linux: "Linux",
  ios: "iOS",
  android: "Android",
  web: "Web",
};

type DevicesView =
  | { status: "loading" }
  | { status: "ready"; devices: RemoteDeviceInfo[] }
  | { status: "unavailable" };

export function asksPassword(key: AccountKeyState | null): boolean {
  return key?.status === "unlocked" || key?.status === "locked";
}

export function DevicesGroup({
  thisDevice,
  room,
  keyState,
}: {
  thisDevice: string;
  room: RoomState | null;
  keyState: AccountKeyState | null;
}) {
  const { t } = useTranslation("settings");
  const [passwordRequest, setPasswordRequest] = useState<PasswordRequest | null>(null);
  const [view, setView] = useState<DevicesView>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [naming, setNaming] = useState<RemoteDeviceInfo | null>(null);
  const [aliasBusy, setAliasBusy] = useState(false);
  const online = (id: string) =>
    id === thisDevice
      ? room?.status === "online"
      : (room?.peers.some((p) => p.id === id && p.online) ?? false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const result = await ipcCallResult("remote", "devices", undefined);
      if (result.ok) setView({ status: "ready", devices: result.value });
      else if (result.kind !== "session-expired") setView({ status: "unavailable" });
    } catch {
      setView({ status: "unavailable" });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const askedFor = useRef(new Set<string>());
  const known = view.status === "ready" ? view.devices : null;
  const newcomers = known
    ? (room?.peers ?? [])
        .filter((p) => !known.some((d) => d.id === p.id) && !askedFor.current.has(p.id))
        .map((p) => p.id)
        .join("\n")
    : "";
  useEffect(() => {
    if (!newcomers) return;
    for (const id of newcomers.split("\n")) askedFor.current.add(id);
    void load();
  }, [newcomers, load]);

  const remove = async (device: RemoteDeviceInfo) => {
    const self = device.id === thisDevice;
    if (!self && asksPassword(keyState)) {
      setPasswordRequest({
        title: t("remote.devices.removeConfirm.title", { name: deviceLabel(device) }),
        description: t("remote.devices.removeConfirm.descriptionRotate"),
        confirmLabel: t("remote.devices.removeConfirm.confirm"),
        destructive: true,
        run: async (password) => {
          const result = await ipcCallResult("remote", "removeDevice", {
            id: device.id,
            password,
          });
          if (result.ok || result.kind === "not-found") {
            void load();
            return null;
          }
          return keyFailureText(t, result.kind);
        },
      });
      return;
    }
    const ok = await showConfirmDialog({
      title: t("remote.devices.removeConfirm.title", { name: deviceLabel(device) }),
      description: self
        ? t("remote.devices.removeConfirm.descriptionSelf")
        : t("remote.devices.removeConfirm.description"),
      confirmLabel: t("remote.devices.removeConfirm.confirm"),
      variant: "destructive",
    });
    if (!ok) return;
    const result = await ipcCallResult("remote", "removeDevice", { id: device.id }).catch(
      () => null,
    );
    if (result === null) setView({ status: "unavailable" });
    else if (!self && (result.ok || result.kind === "not-found")) void load();
    else if (!result.ok && result.kind !== "session-expired") setView({ status: "unavailable" });
  };

  const giveAlias = async (alias: string) => {
    if (!naming) return;
    setAliasBusy(true);
    const result = await ipcCallResult("remote", "setDeviceAlias", {
      id: naming.id,
      alias: alias || null,
    }).catch(() => null);
    setAliasBusy(false);
    setNaming(null);
    if (result === null) setView({ status: "unavailable" });
    else if (result.ok || result.kind === "not-found") void load();
    else if (result.kind !== "session-expired") setView({ status: "unavailable" });
  };

  return (
    <SettingsGroup
      title={t("remote.devices.title")}
      action={
        <button
          type="button"
          aria-label={t("remote.devices.refresh")}
          title={t("remote.devices.refresh")}
          onClick={() => void load()}
          disabled={busy}
          className={iconButtonClass}
        >
          <RefreshCw className={cn("size-3.5", busy && "animate-spin")} aria-hidden="true" />
        </button>
      }
    >
      {view.status === "unavailable" && (
        <p className="text-app-ui-sm text-destructive" role="alert">
          {t("remote.devices.unavailable")}
        </p>
      )}
      {view.status === "ready" && view.devices.length === 0 && (
        <p className="text-app-ui-sm text-muted-foreground">{t("remote.devices.empty")}</p>
      )}
      {view.status === "ready" && view.devices.length > 0 && (
        <div className="flex flex-col gap-0.5" data-testid="remote-devices">
          {view.devices.map((device) => (
            <DeviceRow
              key={device.id}
              device={device}
              current={device.current ?? device.id === thisDevice}
              online={online(device.id)}
              onAlias={() => setNaming(device)}
              onRemove={() => void remove(device)}
            />
          ))}
        </div>
      )}
      <PromptDialog
        request={
          naming && {
            title: t("remote.devices.aliasTitle", { name: deviceLabel(naming) }),
            description: t("remote.devices.aliasDescription", { name: naming.name }),
            label: t("remote.devices.aliasLabel"),
            placeholder: naming.name,
            defaultValue: naming.alias ?? "",
            confirmLabel: t("remote.devices.aliasConfirm"),
            allowEmpty: true,
          }
        }
        busy={aliasBusy}
        onCancel={() => setNaming(null)}
        onConfirm={(alias) => void giveAlias(cutText(alias.trim(), MAX_DEVICE_ALIAS))}
      />
      <PasswordDialog request={passwordRequest} onClose={() => setPasswordRequest(null)} />
    </SettingsGroup>
  );
}

export function DeviceRow({
  device,
  current,
  online = false,
  onAlias,
  onRemove,
}: {
  device: RemoteDeviceInfo;
  current: boolean;
  online?: boolean;
  onAlias?: () => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation("settings");
  const platform = PLATFORMS[device.platform] ?? device.platform;
  const label = deviceLabel(device);
  const seen =
    device.lastSeenAt !== undefined
      ? t("remote.devices.lastSeen", {
          when: dateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
            device.lastSeenAt,
          ),
        })
      : undefined;

  return (
    <div
      className="flex items-center gap-3 rounded-(--radius-control) px-2 py-1.5 hover:bg-[var(--state-hover-bg)]"
      data-testid="remote-device-row"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              online ? "bg-[var(--state-success-fg)]" : "bg-muted-foreground/40",
            )}
            role="img"
            aria-label={online ? t("remote.devices.online") : t("remote.devices.offline")}
            title={online ? t("remote.devices.online") : t("remote.devices.offline")}
          />
          <span className="truncate text-app-body text-foreground">{label}</span>
          {current && <span className={tagClass}>{t("remote.devices.current")}</span>}
        </span>
        <span className="truncate text-app-micro text-muted-foreground">
          {[device.alias ? device.name : null, platform, seen].filter(Boolean).join(" · ")}
        </span>
      </div>
      {onAlias && (
        <button
          type="button"
          aria-label={t("remote.devices.alias", { name: label })}
          title={t("remote.devices.alias", { name: label })}
          onClick={onAlias}
          className={iconButtonClass}
        >
          <Pencil className="size-3.5" aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        aria-label={t("remote.devices.remove", { name: label })}
        title={t("remote.devices.remove", { name: label })}
        onClick={onRemove}
        className={iconButtonClass}
      >
        <Trash2 className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
