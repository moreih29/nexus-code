import type { TFunction } from "i18next";
import { remoteDisplayName } from "../../../services/remote/display-name";

export function withParentHint(
  t: TFunction,
  title: string,
  parent: string | undefined,
  device?: { readonly id: string; readonly name?: string },
): string {
  if (!parent) return title;
  const name = device ? `${remoteDisplayName(device.name) || device.id} · ${parent}` : parent;
  return `${title} · ${t("agentView.list.parent_hint", { name })}`;
}
