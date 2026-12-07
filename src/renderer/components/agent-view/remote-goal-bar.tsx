import type { ReactNode } from "react";
import { useReducer, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ViewGoal } from "../../../../packages/remote-protocol/src";
import type { IpcResult } from "../../../shared/ipc/result";
import { ipcCallResult } from "../../ipc/client";
import type { GoalView } from "../../services/chat/goal";
import type { ChatModel } from "../../services/chat/model";
import { remoteGoalView } from "../../services/remote/goal";
import { sentToPeerChat } from "../../services/remote/peer-chat-sent";
import { GoalBar, type TabGoal } from "../chat/goal-bar";

const GOAL_STOP_MS = 10_000;

const closedGoals = new Map<string, string>();

export async function asked(sent: Promise<IpcResult<unknown>>): Promise<void> {
  const result = await sent;
  if (!result.ok) throw new Error(result.message);
}

function useRemoteGoal(
  view: ViewGoal | null | undefined,
  agent: "claude" | "codex",
): GoalView | null {
  const seen = useRef<{ key: string; endedAt?: number } | null>(null);
  if (!view) return null;
  const goal = remoteGoalView(view, agent);
  if (!goal.ended) {
    seen.current = { key: goal.key };
    return goal;
  }
  if (goal.durationMs !== undefined) return goal;
  if (seen.current?.key === goal.key && goal.setAt !== undefined) {
    seen.current.endedAt ??= Date.now();
    return { ...goal, durationMs: seen.current.endedAt - goal.setAt };
  }
  const { setAt: _unknown, ...untimed } = goal;
  return untimed;
}

export function useRemoteGoalBar({
  view,
  claude,
  sessionKey,
  model,
  reachable,
  deviceName,
  chat: ref,
}: {
  view: ViewGoal | null | undefined;
  claude: boolean;
  sessionKey: string;
  model: ChatModel;
  reachable: boolean;
  deviceName: string;
  chat: { deviceId: string; workspaceId: string; tabId: string };
}): { goalNow: TabGoal | null; goalBar: ReactNode } {
  const { t } = useTranslation();
  const goal = useRemoteGoal(view, claude ? "claude" : "codex");
  const [, goalClosed] = useReducer((n: number) => n + 1, 0);
  const closedGoal = closedGoals.get(sessionKey);
  const closeGoal = (key: string) => {
    closedGoals.set(sessionKey, key);
    goalClosed();
  };
  const goalNow: TabGoal | null = goal
    ? {
        goal,
        running: model.running,
        ...(model.turn?.startedAt !== undefined ? { startedAt: model.turn.startedAt } : {}),
      }
    : null;
  const tabGoal = goal && !(goal.ended && closedGoal === goal.key) ? goalNow : null;
  const runningNow = useRef(model.running);
  runningNow.current = model.running;
  const clearGoal = async () => {
    if (!reachable) throw new Error(t("agentView.remote.viewOnlyNote", { device: deviceName }));
    if (!claude) {
      await asked(
        sentToPeerChat(ref, () =>
          ipcCallResult("remote", "peerChatCommand", { ...ref, name: "goal", args: "clear" }),
        ),
      );
      return;
    }
    if (runningNow.current) {
      await ipcCallResult("remote", "peerChatInterrupt", ref);
      const deadline = Date.now() + GOAL_STOP_MS;
      while (runningNow.current && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await asked(
      sentToPeerChat(ref, () =>
        ipcCallResult("remote", "peerChatSend", { ...ref, text: "/goal clear" }),
      ),
    );
  };
  const goalBar = tabGoal ? (
    <GoalBar
      tab={tabGoal}
      onClear={clearGoal}
      {...(!claude && reachable
        ? {
            onStatus: (status: "active" | "paused") =>
              asked(
                ipcCallResult("remote", "peerChatCommand", {
                  ...ref,
                  name: "goal",
                  args: status === "paused" ? "pause" : "resume",
                }),
              ),
          }
        : {})}
      onClose={() => closeGoal(tabGoal.goal.key)}
    />
  ) : null;
  return { goalNow, goalBar };
}
