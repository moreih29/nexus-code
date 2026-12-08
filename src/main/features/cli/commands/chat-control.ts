import type { CliCommand } from "../registry";
import {
  chatBackground,
  chatEdit,
  chatFork,
  chatPanel,
  chatRemoteControl,
  chatRewind,
  chatStopTask,
  chatUnsend,
} from "./chat-control-edit";
import {
  chatCommandRun,
  chatCommandsList,
  chatFiles,
  chatHistory,
  chatResume,
} from "./chat-control-history";
import { chatProfiles } from "./chat-profiles";
import { chatProfilesAdd } from "./chat-profiles-add";
import { chatProfilesEdit, chatProfilesRemove } from "./chat-profiles-edit";
import {
  chatProfilesDefault,
  chatProfilesRules,
  chatProfilesRulesRemove,
  chatProfilesRulesSet,
} from "./chat-profiles-rules";
import { chatUsage } from "./chat-profiles-usage";

export const chatControlCommands: CliCommand[] = [
  chatPanel,
  chatUnsend,
  chatEdit,
  chatRewind,
  chatFork,
  chatBackground,
  chatStopTask,
  chatRemoteControl,
  chatCommandsList,
  chatCommandRun,
  chatHistory,
  chatProfiles,
  chatProfilesAdd,
  chatProfilesEdit,
  chatProfilesRemove,
  chatProfilesDefault,
  chatProfilesRules,
  chatProfilesRulesSet,
  chatProfilesRulesRemove,
  chatUsage,
  chatFiles,
  chatResume,
];
