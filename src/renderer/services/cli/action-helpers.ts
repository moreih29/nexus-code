import { type Tab, useTabsStore } from "@/state/stores/tabs";
import { classifyUrl } from "../../../shared/browser/url-classifier";
import { FAILURE } from "../chat/failure-text";
import { UiRequestError } from "./handler";

export function tabRecord(workspaceId: string, tabId: string): Tab {
  const tab = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId];
  if (!tab) throw new UiRequestError(FAILURE.tabGone);
  return tab;
}

export function navigableUrl(input: string): string {
  const result = classifyUrl(input);
  if (result.kind === "navigate") return result.url;
  throw new UiRequestError(
    result.kind === "blocked" ? (result.error ?? `cannot open ${input}`) : `not a URL: ${input}`,
  );
}

export async function callOrFail(
  result: Promise<{ ok: boolean; message?: string }>,
): Promise<void> {
  const settled = await result;
  if (!settled.ok) throw new UiRequestError(settled.message ?? "the app refused");
}
