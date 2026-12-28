import { revealOf } from "../../services/chat/app-commands";
import { shownFailure } from "../../services/chat/failure-text";
import type { ToolCall } from "../../services/chat/model";
import { relayedOf, withRelayed } from "../../services/chat/relayed";
import { revealPart } from "../../services/chat/store";
import { showToast } from "../ui/toast";
import { toolSummary } from "./tool-row";
import type { AgentTab } from "./use-agent-tab";

export interface TypedCommand {
  name: string;
  args: string;
}

export function commandContextOf(tab: AgentTab) {
  const { workspaceId, tabId, rootPath, props, source } = tab;
  return {
    workspaceId,
    tabId,
    cwd: props.cwd,
    rootPath,
    items: withRelayed(source.items, relayedOf(props)),
    tools: source.tools,
    summarize: (tool: ToolCall) => toolSummary(tool, props.cwd),
  };
}

export function composerCommand(
  tab: AgentTab,
  {
    configOf,
    parse,
    run,
  }: {
    configOf: (text: string) => { focus?: string } | null;
    parse: (text: string) => TypedCommand | null;
    run: (command: TypedCommand) => Promise<void>;
  },
): (text: string) => boolean {
  return (text) => {
    const config = configOf(text);
    if (config) {
      tab.setConfig(config);
      return true;
    }
    const part = revealOf(text);
    if (part) {
      revealPart(tab.controller.key, part);
      return true;
    }
    const command = parse(text);
    if (!command) return false;
    if (command.name === "resume") {
      if (tab.state.model.running)
        showToast({ kind: "warning", message: tab.t("chat.commands.resume_busy") });
      else tab.setResumeQuery(command.args);
      return true;
    }
    run(command).catch((err: Error) =>
      showToast({ kind: "error", message: shownFailure(err.message) }),
    );
    return true;
  };
}
