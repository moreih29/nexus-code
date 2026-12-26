import type { CodexFork } from "../../../../shared/types/layout";
import { useTabsStore } from "../../../state/stores/tabs";
import { forkTitle } from "../app-commands";
import type { AssistantItem, UserItem } from "../model";
import type { CodexController } from "./controller";

export function titledForkPoint(
  controller: Pick<CodexController, "forkPoint">,
  workspaceId: string,
  tabId: string,
  item?: UserItem | AssistantItem,
): CodexFork {
  const shown = useTabsStore.getState().byWorkspace[workspaceId]?.[tabId]?.title;
  return { ...controller.forkPoint(item), ...forkTitle(shown) };
}
