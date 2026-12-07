import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type AgentProfiles,
  type MatchOptions,
  PROFILE_AGENTS,
  type ProfileRule,
  type ProfileTarget,
  type ProfileWorkspace,
  profileOf,
  profilesOf,
  resolveProfile,
  ruleMatches,
} from "../../../../shared/agent-profiles/profiles";
import { CONSENT_AGENT_NAMES, type ProfileRuleCopy } from "../../../../shared/cli/consent-copy";
import type { CliChange } from "../../../../shared/cli/ui";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import type { WorkspaceMeta } from "../../../../shared/types/workspace";
import { shortId } from "../../../../shared/util/short-id";
import { expandHome } from "../../agent-profiles/local";
import { parseSshConfig } from "../../ssh/config";
import { CliUsageError, type FlagSpec, type FlagValues } from "../args";
import { type CliContext, CliError, resolveWorkspace } from "../context";
import { oneLine, table } from "../format";
import { callerPath } from "../paths";
import { profileName } from "./chat-profiles-view";

export const AGENT_FLAG = {
  type: "string",
  value: "AGENT",
  description: "claude or codex (the profile's agent by default)",
} as const satisfies FlagSpec;

export interface RulesOptions {
  matching?: MatchOptions;
  sshConfig?: string;
}

export function matchingOf(options: RulesOptions): MatchOptions {
  return options.matching ?? { home: os.homedir(), windows: process.platform === "win32" };
}

function subjectOf(workspace: WorkspaceMeta, all: readonly WorkspaceMeta[]): ProfileWorkspace {
  const parentId = workspace.task?.parentId;
  const parent = parentId ? all.find((w) => w.id === parentId) : undefined;
  return {
    id: workspace.id,
    location: workspace.location,
    ...(parent ? { parent: { id: parent.id, location: parent.location } } : {}),
  };
}

function matchedBy(rule: ProfileRule, all: readonly WorkspaceMeta[], matching: MatchOptions) {
  return all.filter((w) => !w.task && ruleMatches(rule, subjectOf(w, all), matching));
}

function appliesTo(rule: ProfileRule, all: readonly WorkspaceMeta[], matching: MatchOptions) {
  return matchedBy(rule, all, matching).length;
}

export function othersOf(
  ctx: CliContext,
  rule: ProfileRule,
  all: readonly WorkspaceMeta[],
  matching: MatchOptions,
): string[] {
  return matchedBy(rule, all, matching)
    .map(({ id }) => id)
    .filter((id) => id !== ctx.caller.workspaceId);
}

function tilde(dir: string, matching: MatchOptions): string {
  const home = matching.home;
  if (!home) return dir;
  if (dir === home) return "~";
  const sep = matching.windows ? /[\\/]/ : /\//;
  return dir.startsWith(home) && sep.test(dir.charAt(home.length))
    ? `~${dir.slice(home.length)}`
    : dir;
}

function targetName(
  target: ProfileTarget,
  all: readonly WorkspaceMeta[],
  matching: MatchOptions,
): string {
  if (target.kind === "folder") return tilde(target.path, matching);
  if (target.kind === "ssh") return target.host;
  return all.find((w) => w.id === target.workspaceId)?.name ?? shortId(target.workspaceId);
}

interface ProfileRef {
  id: string;
  name: string;
}

function refOf(config: AgentProfiles, agent: ChatAgent, id: string | undefined) {
  if (id === undefined) return undefined;
  const profile = profilesOf(config, agent).find((p) => p.id === id);
  return { id, name: profile ? profileName(profile) : id } satisfies ProfileRef;
}

export function routingOf(config: AgentProfiles): string {
  return JSON.stringify({ rules: config.rules, defaults: config.defaults });
}

export function ruleView(
  config: AgentProfiles,
  rule: ProfileRule,
  all: readonly WorkspaceMeta[],
  matching: MatchOptions,
) {
  const { target } = rule;
  const claude = refOf(config, "claude", rule.claude);
  const codex = refOf(config, "codex", rule.codex);
  return {
    id: rule.id,
    target: { ...target, name: targetName(target, all, matching) },
    ...(claude ? { claude } : {}),
    ...(codex ? { codex } : {}),
    applies: appliesTo(rule, all, matching),
  };
}

type RuleView = ReturnType<typeof ruleView>;

export function rulesTable(rules: readonly RuleView[]): string {
  return table(
    ["TARGET", "KIND", "CLAUDE", "CODEX", "APPLIES", "ID"],
    rules.map((rule) => [
      oneLine(rule.target.name, 80),
      rule.target.kind,
      rule.claude ? oneLine(rule.claude.name, 40) : "inherit",
      rule.codex ? oneLine(rule.codex.name, 40) : "inherit",
      String(rule.applies),
      shortId(rule.id),
    ]),
  );
}

export function defaultsOf(config: AgentProfiles) {
  return PROFILE_AGENTS.map((agent) => {
    const profile = profileOf(config, agent, config.defaults[agent]);
    return { agent, id: profile.id, name: profileName(profile) };
  });
}

export function ask(
  ctx: CliContext,
  toWorkspaceId: string,
  change: CliChange,
  otherWorkspaces = false,
) {
  return ctx.services.askUser(
    {
      fromWorkspaceId: ctx.caller.workspaceId,
      fromTabId: ctx.caller.tabId,
      toWorkspaceId,
      change: { ...change, eachTime: true },
      ...(otherWorkspaces ? { otherWorkspaces } : {}),
    },
    ctx.signal,
  );
}

export function unchanged(ctx: CliContext, before: string): AgentProfiles {
  ctx.signal?.throwIfAborted();
  const now = ctx.services.profileConnections.config();
  if (routingOf(now) !== before) {
    throw new CliError(
      "The profile rules or defaults changed while waiting for approval; run the command again",
    );
  }
  return now;
}

export const TARGET_FLAGS = {
  folder: {
    type: "string",
    value: "PATH",
    description: "A folder and its subfolders (relative to the current folder)",
  },
  ssh: {
    type: "string",
    value: "HOST",
    description: "An SSH host from ~/.ssh/config or a workspace",
  },
  workspace: { type: "string", value: "WS", description: "A workspace by name or id" },
} as const satisfies Record<string, FlagSpec>;

type TargetFlag = keyof typeof TARGET_FLAGS;

export function targetFlag(flags: FlagValues): { flag: TargetFlag; value: string } | undefined {
  const given = (Object.keys(TARGET_FLAGS) as TargetFlag[]).filter(
    (flag) => flags[flag] !== undefined,
  );
  if (given.length > 1) {
    throw new CliUsageError("Give one of --folder, --ssh or --workspace");
  }
  const [flag] = given;
  if (flag === undefined) return undefined;
  const raw = flags[flag];
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.length > 1024 || /\p{Cc}/u.test(value)) {
    throw new CliUsageError(`Give --${flag} a value without control characters`);
  }
  return { flag, value };
}

async function knownSshHosts(ctx: CliContext, configPath: string): Promise<string[]> {
  const fromWorkspaces = ctx.services
    .listWorkspaces()
    .flatMap(({ location }) =>
      location.kind === "ssh" ? [location.configAlias || location.host || ""] : [],
    );
  const text = await readFile(configPath, "utf8").catch(() => "");
  const fromConfig = parseSshConfig(text).map(({ alias }) => alias);
  return [...new Set([...fromWorkspaces, ...fromConfig])].filter(
    (host) => host !== "" && !host.includes("*"),
  );
}

export interface Target {
  target: ProfileTarget;
  workspace?: WorkspaceMeta;
}

export async function targetOf(
  ctx: CliContext,
  given: { flag: TargetFlag; value: string },
  options: RulesOptions,
  existing: boolean,
): Promise<Target> {
  const matching = matchingOf(options);
  if (given.flag === "folder") {
    const input = given.value;
    const absolute =
      input === "~" || input.startsWith("~/") || input.startsWith("~\\")
        ? path.resolve(expandHome(input, matching.home))
        : callerPath(ctx, input);
    if (!existing) {
      const found = await stat(absolute).catch(() => null);
      if (!found?.isDirectory()) throw new CliUsageError(`--folder: ${absolute} is not a folder`);
    }
    return { target: { kind: "folder", path: absolute } };
  }
  if (given.flag === "ssh") {
    const host = given.value;
    if (existing) return { target: { kind: "ssh", host } };
    if (/[\s*?]/.test(host) || host.length > 255) {
      throw new CliUsageError("--ssh takes one host name without spaces or wildcards");
    }
    const known = await knownSshHosts(
      ctx,
      options.sshConfig ?? path.join(os.homedir(), ".ssh", "config"),
    );
    const match = known.find((name) => name.toLowerCase() === host.toLowerCase());
    if (!match) {
      throw new CliUsageError(
        `--ssh: "${oneLine(host, 80)}" is not a host of ~/.ssh/config or an SSH workspace`,
      );
    }
    return { target: { kind: "ssh", host: match } };
  }
  const workspace = resolveWorkspace(ctx, given.value);
  if (workspace.task) {
    throw new CliUsageError(
      "A worktree task follows its parent workspace's rule; give the parent workspace",
    );
  }
  return { target: { kind: "workspace", workspaceId: workspace.id }, workspace };
}

export function ruleChange(
  config: AgentProfiles,
  rule: ProfileRule,
  copy: Omit<ProfileRuleCopy, "target" | "applies" | "others">,
  all: readonly WorkspaceMeta[],
  matching: MatchOptions,
  others: number,
): CliChange {
  const name = targetName(rule.target, all, matching);
  return {
    kind: "profileRule",
    detail: name,
    profileRule: {
      target: { kind: rule.target.kind, name },
      applies: appliesTo(rule, all, matching),
      ...(others ? { others } : {}),
      ...copy,
      lines: copy.lines.map((line) => ({
        agent: line.agent,
        ...(line.from !== undefined
          ? { from: line.from && (refOf(config, line.agent, line.from)?.name ?? line.from) }
          : {}),
        ...(line.to !== undefined
          ? { to: line.to && (refOf(config, line.agent, line.to)?.name ?? line.to) }
          : {}),
      })),
    },
  };
}

export async function approveRule(
  ctx: CliContext,
  config: AgentProfiles,
  target: Target,
  rule: ProfileRule,
  change: CliChange,
  others: readonly string[],
  matching: MatchOptions,
): Promise<AgentProfiles> {
  const before = routingOf(config);
  await ask(ctx, target.workspace?.id ?? ctx.caller.workspaceId, change, others.length > 0);
  const now = unchanged(ctx, before);
  const after = othersOf(ctx, rule, ctx.services.listWorkspaces(), matching);
  if (after.join("\n") !== others.join("\n")) {
    throw new CliError(
      "The workspaces the rule applies to changed while waiting for approval; run the command again",
    );
  }
  return now;
}

interface AgentChoice {
  id: string;
  name: string;
  source: ProfileTarget["kind"] | "default";
  rule?: string;
}

export function workspaceChoice(ctx: CliContext, config: AgentProfiles, matching: MatchOptions) {
  const all = ctx.services.listWorkspaces();
  const own = all.find((w) => w.id === ctx.caller.workspaceId);
  if (!own) return undefined;
  const subject = subjectOf(own, all);
  const choose = (agent: ChatAgent): AgentChoice => {
    const { profile, source } = resolveProfile(config, agent, subject, matching);
    return {
      id: profile.id,
      name: profileName(profile),
      source: source.kind,
      ...("ruleId" in source ? { rule: source.ruleId } : {}),
    };
  };
  return { id: own.id, name: own.name, claude: choose("claude"), codex: choose("codex") };
}

export function choiceText(choice: NonNullable<ReturnType<typeof workspaceChoice>>): string {
  const parts = PROFILE_AGENTS.map((agent) => {
    const { name, source } = choice[agent];
    const why = source === "default" ? "default" : `${source} rule`;
    return `${CONSENT_AGENT_NAMES[agent]} ${oneLine(name, 40)} (${why})`;
  });
  return `This workspace (${oneLine(choice.name, 80)}): ${parts.join(" · ")}`;
}
