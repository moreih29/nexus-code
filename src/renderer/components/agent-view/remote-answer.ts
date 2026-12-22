import type { PermissionAnswer } from "../../services/chat/controller/support";
import type { PermissionRequest } from "../../services/chat/model";

function planModeOf(
  updates: readonly unknown[] | undefined,
): "acceptEdits" | "default" | undefined {
  for (const update of updates ?? []) {
    const { type, mode } = (update ?? {}) as { type?: unknown; mode?: unknown };
    if (type === "setMode" && (mode === "acceptEdits" || mode === "default")) return mode;
  }
  return undefined;
}

export function remoteAnswerOf(
  answer: PermissionAnswer,
  request: PermissionRequest,
  planModeOptions: boolean,
): {
  decision: "allow" | "deny";
  message?: string;
  updatedInput?: Record<string, unknown>;
  stop?: boolean;
  always?: number[];
  planMode?: "acceptEdits" | "default";
} {
  switch (answer.kind) {
    case "allow": {
      const planMode =
        planModeOptions && request.toolName === "ExitPlanMode"
          ? planModeOf(answer.updatedPermissions)
          : undefined;
      return {
        decision: "allow",
        ...(answer.updatedInput ? { updatedInput: answer.updatedInput } : {}),
        ...(planMode ? { planMode } : {}),
      };
    }
    case "allow-always": {
      const always = (answer.suggestions ?? request.suggestions).flatMap((raw) => {
        const index = (raw as { index?: unknown } | null)?.index;
        return typeof index === "number" ? [index] : [];
      });
      return { decision: "allow", ...(always.length > 0 ? { always } : {}) };
    }
    case "deny":
      return { decision: "deny", ...(answer.message ? { message: answer.message } : {}) };
    case "deny-stop":
      return {
        decision: "deny",
        stop: true,
        ...(answer.message ? { message: answer.message } : {}),
      };
  }
}
