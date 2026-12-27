import { afterAll, expect, it, mock } from "bun:test";

import type { ToastInput } from "../../../../../src/renderer/components/ui/toast";

const listeners = new Map<string, (payload: unknown) => void>();
const CLIENT = "../../../../../src/renderer/ipc/client";
const previousClient = { ...(await import(CLIENT)) };
mock.module(CLIENT, () => ({
  ...previousClient,
  ipcListen: (channel: string, event: string, handler: (payload: unknown) => void) => {
    listeners.set(`${channel}.${event}`, handler);
    return () => listeners.delete(`${channel}.${event}`);
  },
}));
afterAll(() => {
  mock.module(CLIENT, () => previousClient);
});

const { initBrowserPermissionSubscriptions } = await import(
  "../../../../../src/renderer/state/operations/browser-permission"
);
const { useBrowserPermissionsStore } = await import(
  "../../../../../src/renderer/state/stores/browser-permissions"
);
const { watchToasts } = await import("../../../../../src/renderer/components/ui/toast");

it("a decision remembered or forgotten in main tells an open Settings page to reload", () => {
  initBrowserPermissionSubscriptions();
  const before = useBrowserPermissionsStore.getState().rememberedRevision;
  listeners.get("browserPermission.rememberedChanged")?.({ workspaceId: "ws" });
  expect(useBrowserPermissionsStore.getState().rememberedRevision).toBe(before + 1);
});

it("a camera the system refuses to the app is told with a way to its settings", () => {
  const shown: ToastInput[] = [];
  const stop = watchToasts((toast) => shown.push(toast));
  initBrowserPermissionSubscriptions();
  listeners.get("browserPermission.systemDenied")?.({ kind: "camera" });
  stop();
  expect(shown).toHaveLength(1);
  expect(shown[0]?.actions?.[0]?.dedupeKey).toBe("privacy-settings:camera");
});
