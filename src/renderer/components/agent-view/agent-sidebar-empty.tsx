import { useTranslation } from "react-i18next";
import type { ActivityByKey } from "@/services/agent-sessions/agents";
import type { Agents } from "@/services/agent-view/agents";

export interface GroupsProps {
  agents: Agents;
  activity: ActivityByKey;
  query: string;
}

export function NoMatch() {
  const { t } = useTranslation();
  return (
    <p className="px-2 py-4 text-center text-app-ui-sm text-muted-foreground">
      {t("agentList.list.no_match")}
    </p>
  );
}

export function NoWorkspaces() {
  const { t } = useTranslation();
  return (
    <p className="px-2 py-4 text-center text-app-ui-sm text-muted-foreground whitespace-pre-line">
      {t("sidebar.no_workspaces")}
    </p>
  );
}
