import { useMemo } from "react";
import { type AgentProfile, profileOf } from "../../../shared/agent-profiles/profiles";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import { useAgentProfilesStore } from "../../state/stores/agent-profiles";

export function useTabProfile(agent: ChatAgent, profileId: string | undefined): AgentProfile {
  const config = useAgentProfilesStore((s) => s.config);
  return useMemo(() => profileOf(config, agent, profileId), [config, agent, profileId]);
}
