import { randomUUID } from "node:crypto";
import {
  type AgentProfile,
  hasProfile,
  PROFILE_AGENTS,
  type ProfileRule,
  profileOf,
  ruleOfTarget,
  withRuleProfile,
} from "../../../../shared/agent-profiles/profiles";
import { CONSENT_AGENT_NAMES } from "../../../../shared/cli/consent-copy";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { CliUsageError, exactArgs } from "../args";
import { type CliContext, CliError } from "../context";
import { oneLine, table } from "../format";
import { onAppMachine } from "../paths";
import { type CliCommand, output } from "../registry";
import { chatAgentFlag } from "./chat";
import {
  AGENT_FLAG,
  approveRule,
  ask,
  choiceText,
  defaultsOf,
  matchingOf,
  othersOf,
  type RulesOptions,
  routingOf,
  ruleChange,
  rulesTable,
  ruleView,
  TARGET_FLAGS,
  type Target,
  targetFlag,
  targetOf,
  unchanged,
  workspaceChoice,
} from "./chat-profiles-rules-support";
import { localProfile, profileName } from "./chat-profiles-view";

export const chatProfilesDefault = {
  path: ["chat", "profiles", "default"],
  summary: "Show or change the default profile of each agent on this computer",
  args: "[profile]",
  details:
    "Without a profile, prints the profile each agent uses where no rule matches. With one (its\n" +
    "name or id; --agent when a Claude and a Codex profile share it), makes it that agent's default\n" +
    "with the user's approval each time, as Settings › Agents › Rules › Defaults does. New tabs use it.",
  flags: { agent: AGENT_FLAG },
  async run(ctx, { flags, positionals }) {
    const [selector, ...extra] = positionals;
    if (extra.length) throw new CliUsageError("Give at most one <profile>");
    const agentFilter =
      flags.agent === undefined ? undefined : chatAgentFlag(flags.agent, "claude");
    const connections = ctx.services.profileConnections;
    const config = connections.config();
    if (selector === undefined) {
      const defaults = defaultsOf(config).filter(
        ({ agent }) => agentFilter === undefined || agent === agentFilter,
      );
      return output(
        table(
          ["AGENT", "DEFAULT PROFILE", "ID"],
          defaults.map((row) => [row.agent, oneLine(row.name, 80), row.id]),
        ),
        { defaults },
        { records: defaults },
      );
    }
    if (!onAppMachine(ctx)) throw new CliError("Run this command in a local workspace");
    const profile = localProfile(ctx, selector, agentFilter);
    const { agent } = profile;
    const current = profileOf(config, agent, config.defaults[agent]);
    if (current.id === profile.id) {
      throw new CliUsageError(
        `"${oneLine(profileName(profile), 80)}" is already the default ${agent} profile`,
      );
    }
    const before = routingOf(config);
    await ask(ctx, ctx.caller.workspaceId, {
      kind: "profileDefault",
      detail: CONSENT_AGENT_NAMES[agent],
      profileDefault: { agent, from: profileName(current), to: profileName(profile) },
    });
    const now = unchanged(ctx, before);
    if (!hasProfile(now, agent, profile.id)) {
      throw new CliError("The profile was removed while waiting for approval");
    }
    connections.saveRouting({
      rules: now.rules,
      defaults: { ...now.defaults, [agent]: profile.id },
    });
    const row = { agent, id: profile.id, name: profileName(profile) };
    return output(
      `The default ${agent} profile is now "${oneLine(row.name, 80)}" (${row.id}). New tabs use it.`,
      { ...row, from: { id: current.id, name: profileName(current) } },
    );
  },
} satisfies CliCommand;

export const chatProfilesRules = {
  path: ["chat", "profiles", "rules"],
  summary: "List the rules that choose a profile by workspace, folder or SSH host",
  details:
    "As Settings › Agents › Rules: a workspace rule wins over a deeper folder rule, which wins over\n" +
    "an SSH host rule; workspaces no rule matches use the default (chat profiles default).\n" +
    "inherit means the rule leaves that agent to the next rule or the default. APPLIES counts the\n" +
    "workspaces the rule matches. The last line shows what this workspace uses.\n" +
    "Change them on this computer with chat profiles rules set and rules remove.",
  async run(ctx, { positionals }, options: RulesOptions = {}) {
    exactArgs(positionals);
    const matching = matchingOf(options);
    const config = ctx.services.profileConnections.config();
    const all = ctx.services.listWorkspaces();
    const rules = config.rules.map((rule) => ruleView(config, rule, all, matching));
    const defaults = defaultsOf(config);
    const choice = workspaceChoice(ctx, config, matching);
    const text = [
      `Defaults: ${defaults
        .map(({ agent, name }) => `${CONSENT_AGENT_NAMES[agent]} ${oneLine(name, 40)}`)
        .join(" · ")}`,
      rules.length ? rulesTable(rules) : "No rules.",
      ...(choice ? [choiceText(choice)] : []),
    ].join("\n\n");
    return output(
      text,
      { rules, defaults, ...(choice ? { workspace: choice } : {}) },
      { records: rules },
    );
  },
} satisfies CliCommand;

export const chatProfilesRulesSet = {
  path: ["chat", "profiles", "rules", "set"],
  summary: "Choose an agent's profile for a workspace, folder or SSH host with the user's approval",
  details:
    "Give one target: --folder PATH (an existing folder; its subfolders too), --ssh HOST (a host of\n" +
    "~/.ssh/config or an SSH workspace) or --workspace WS (not a worktree task: tasks follow their\n" +
    "parent). Then --profile NAME, or --inherit with --agent to let that agent fall back to the next\n" +
    "rule or the default. --agent is needed when the profile name is used by both agents. A target\n" +
    "with a rule already changes that rule. The user approves each time; a rule that applies to\n" +
    "another workspace also follows the setting for changing other workspaces, whatever the\n" +
    "target. New tabs use it.",
  flags: {
    ...TARGET_FLAGS,
    agent: AGENT_FLAG,
    profile: { type: "string", value: "NAME", description: "The profile by name or id" },
    inherit: { type: "boolean", description: "Leave the agent to the next rule or the default" },
  },
  async run(ctx, { flags, positionals }, options: RulesOptions = {}) {
    exactArgs(positionals);
    if (!onAppMachine(ctx)) throw new CliError("Run this command in a local workspace");
    const given = targetFlag(flags);
    if (!given) throw new CliUsageError("Give --folder PATH, --ssh HOST or --workspace WS");
    const inherit = flags.inherit === true;
    if (inherit === (flags.profile !== undefined)) {
      throw new CliUsageError("Give --profile NAME or --inherit");
    }
    const agentFilter =
      flags.agent === undefined ? undefined : chatAgentFlag(flags.agent, "claude");
    if (inherit && agentFilter === undefined) {
      throw new CliUsageError("--inherit needs --agent claude or codex");
    }
    let profile: AgentProfile | undefined;
    if (!inherit) {
      const selector = typeof flags.profile === "string" ? flags.profile.trim() : "";
      if (!selector || selector.length > 64) {
        throw new CliUsageError("--profile takes a profile name or id of up to 64 characters");
      }
      profile = profileFor(ctx, selector, agentFilter);
    }
    const agent = (profile?.agent ?? agentFilter) as ChatAgent;
    const matching = matchingOf(options);
    const target = await targetOf(ctx, given, options, false);
    const connections = ctx.services.profileConnections;
    const config = connections.config();
    const all = ctx.services.listWorkspaces();
    const existing = ruleOfTarget(config, target.target, matching);
    const from = existing?.[agent] ?? null;
    const to = profile?.id ?? null;
    if (!existing && to === null) {
      throw new CliUsageError("No rule for this target; nothing to change");
    }
    if (existing && from === to) throw new CliUsageError("Nothing to change");
    const next = withRuleProfile(config, target.target, agent, to, randomUUID, matching, true);
    const rule = ruleOfTarget(next, target.target, matching) as ProfileRule;
    const others = othersOf(ctx, rule, all, matching);
    const change = ruleChange(
      next,
      rule,
      { lines: [{ agent, ...(existing ? { from } : {}), to }] },
      all,
      matching,
      others.length,
    );
    const now = await approveRule(ctx, config, target, rule, change, others, matching);
    if (profile && !hasProfile(now, agent, profile.id)) {
      throw new CliError("The profile was removed while waiting for approval");
    }
    connections.saveRouting({ rules: next.rules, defaults: now.defaults });
    const view = ruleView(next, rule, all, matching);
    const choice = workspaceChoice(ctx, next, matching);
    return output([rulesTable([view]), ...(choice ? [choiceText(choice)] : [])].join("\n\n"), {
      ...view,
      changed: [agent],
      ...(existing ? {} : { added: true }),
      ...(choice ? { workspace: choice } : {}),
    });
  },
} satisfies CliCommand;

function profileFor(ctx: CliContext, selector: string, agent: ChatAgent | undefined) {
  if (agent === undefined) return localProfile(ctx, selector, undefined);
  try {
    return localProfile(ctx, selector, agent);
  } catch (error) {
    const other: ChatAgent = agent === "claude" ? "codex" : "claude";
    const found = (() => {
      try {
        return localProfile(ctx, selector, other);
      } catch {
        return undefined;
      }
    })();
    if (found) {
      throw new CliUsageError(
        `"${oneLine(selector, 64)}" is a ${other} profile; give --agent ${other} or a ${agent} profile`,
      );
    }
    throw error;
  }
}

export const chatProfilesRulesRemove = {
  path: ["chat", "profiles", "rules", "remove"],
  summary: "Remove a profile rule on this computer with the user's approval",
  args: "[rule]",
  details:
    "Give the rule's id (or its start) from chat profiles rules, or its target with --folder,\n" +
    "--ssh or --workspace. Workspaces it matched fall back to the next rule or the default. The\n" +
    "user approves each time; a rule that applies to another workspace also follows the setting\n" +
    "for changing other workspaces.",
  flags: {
    folder: TARGET_FLAGS.folder,
    ssh: { type: "string", value: "HOST", description: "An SSH host" },
    workspace: TARGET_FLAGS.workspace,
  },
  async run(ctx, { flags, positionals }, options: RulesOptions = {}) {
    if (!onAppMachine(ctx)) throw new CliError("Run this command in a local workspace");
    const [selector, ...extra] = positionals;
    if (extra.length) throw new CliUsageError("Give one <rule>");
    const given = targetFlag(flags);
    if ((selector === undefined) === (given === undefined)) {
      throw new CliUsageError("Give a <rule> id or one of --folder, --ssh or --workspace");
    }
    const matching = matchingOf(options);
    const connections = ctx.services.profileConnections;
    const config = connections.config();
    const all = ctx.services.listWorkspaces();
    let rule: ProfileRule | undefined;
    let target: Target | undefined;
    if (given) {
      target = await targetOf(ctx, given, options, true);
      rule = ruleOfTarget(config, target.target, matching);
      if (!rule) throw new CliError("No rule for this target. See nexus chat profiles rules.");
    } else {
      const wanted = (selector as string).trim().toLowerCase();
      const matches = config.rules.filter(
        (r) => r.id.toLowerCase() === wanted || (wanted.length >= 4 && r.id.startsWith(wanted)),
      );
      if (matches.length > 1) throw new CliError(`more than one rule starts with "${wanted}"`);
      rule = matches[0];
      if (!rule) {
        throw new CliError(`no rule "${oneLine(wanted, 64)}". See nexus chat profiles rules.`);
      }
      const { target: ruleTarget } = rule;
      const workspace =
        ruleTarget.kind === "workspace"
          ? all.find((w) => w.id === ruleTarget.workspaceId)
          : undefined;
      target = { target: rule.target, ...(workspace ? { workspace } : {}) };
    }
    const found = rule;
    const lines = PROFILE_AGENTS.flatMap((agent) =>
      found[agent] === undefined ? [] : [{ agent, from: found[agent] }],
    );
    const others = othersOf(ctx, found, all, matching);
    const change = ruleChange(
      config,
      found,
      { lines, removed: true },
      all,
      matching,
      others.length,
    );
    const now = await approveRule(ctx, config, target, found, change, others, matching);
    connections.saveRouting({
      rules: now.rules.filter(({ id }) => id !== found.id),
      defaults: now.defaults,
    });
    const view = ruleView(config, found, all, matching);
    const choice = workspaceChoice(ctx, connections.config(), matching);
    return output(
      [
        `Removed the rule for ${view.target.kind} ${oneLine(view.target.name, 80)}.`,
        ...(choice ? [choiceText(choice)] : []),
      ].join("\n"),
      { ...view, removed: true, ...(choice ? { workspace: choice } : {}) },
    );
  },
} satisfies CliCommand;
