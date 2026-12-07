import type { BehaviorValue } from "../../../../shared/agent-profiles/behavior";
import {
  type AgentProfile,
  isDefaultProfileId,
  PROFILE_AGENTS,
  profilesOf,
  SHARED_BY_DEFAULT,
} from "../../../../shared/agent-profiles/profiles";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { readBehavior } from "../../agent-profiles/behavior";
import {
  type ProfileConnectionFields,
  type ProfileConnectionView,
  type ProfileModelView,
  profilesNamed,
  redactedConnectionView,
  withProfileConnections,
} from "../../agent-profiles/connection-view";
import { CliUsageError, type FlagValues } from "../args";
import { type CliContext, CliError } from "../context";
import { oneLine, table } from "../format";

export function profileTable(
  rows: readonly {
    agent: ChatAgent;
    name: string;
    id: string;
    workspaceDefault: boolean;
    path?: string;
  }[],
): string {
  return table(
    ["AGENT", "NAME", "ID", "WORKSPACE DEFAULT", "PATH"],
    rows.map((row) => [
      row.agent,
      row.name,
      row.id,
      row.workspaceDefault ? "yes" : "",
      row.path ?? "",
    ]),
  );
}

export const AGENT_FLAG = {
  type: "string",
  value: "AGENT",
  description: "claude (default) or codex",
} as const;

export interface ProfileRow extends ProfileConnectionFields, ProfileExtras {
  id: string;
  name: string;
  agent: ChatAgent;
  workspaceDefault: boolean;
  path?: string;
}

interface BehaviorView {
  file: string;
  sharedWithDefault: boolean;
  values: Record<string, BehaviorValue>;
  unsupported?: string[];
  broken?: string;
}

interface ProfileExtras {
  shared?: string[];
  env?: string[];
  behavior?: BehaviorView;
}

export async function profileExtras(
  profile: AgentProfile,
  withBehavior: boolean,
): Promise<ProfileExtras> {
  const env = Object.keys(profile.env ?? {});
  const behavior = withBehavior
    ? await readBehavior(profile).then(
        (file): BehaviorView => ({
          file: file.name,
          sharedWithDefault: file.shared,
          values: file.values,
          ...(file.unsupported.length ? { unsupported: file.unsupported } : {}),
          ...(file.broken ? { broken: file.broken } : {}),
        }),
        () => undefined,
      )
    : undefined;
  return {
    ...(isDefaultProfileId(profile.id)
      ? {}
      : { shared: profile.shared ?? [...SHARED_BY_DEFAULT[profile.agent]] }),
    ...(env.length ? { env } : {}),
    ...(behavior ? { behavior } : {}),
  };
}

function behaviorText(behavior: BehaviorView): string {
  const parts = [oneLine(behavior.file, 32)];
  if (behavior.broken) parts.push(`unreadable: ${oneLine(behavior.broken, 120)}`);
  for (const [id, value] of Object.entries(behavior.values)) {
    const shown = typeof value === "boolean" ? (value ? "on" : "off") : String(value);
    parts.push(`${oneLine(id, 32)} ${oneLine(shown, 80)}`);
  }
  if (behavior.sharedWithDefault) parts.push("shared with the default profile");
  return `  Behavior ${parts.join(" · ")}`;
}

export function extrasText(rows: readonly ProfileRow[]): string {
  return rows
    .flatMap((row) => {
      const head = [`${oneLine(row.name, 80)} (${oneLine(row.id, 64)})`];
      if (row.shared) head.push(`shared ${row.shared.length ? row.shared.join(", ") : "none"}`);
      if (row.env?.length) head.push(`env ${row.env.map((n) => oneLine(n, 128)).join(", ")}`);
      if (head.length === 1 && !row.behavior) return [];
      return [[head.join(" · "), ...(row.behavior ? [behaviorText(row.behavior)] : [])].join("\n")];
    })
    .join("\n\n");
}

export function pickProfile<T extends { id: string; name: string }>(
  profiles: readonly T[],
  selector: string,
  where = "",
): T {
  const matches = profilesNamed(profiles, selector);
  if (matches.length > 1) {
    throw new CliError(
      `more than one profile matches "${selector}"${where}. Give --agent or its id from nexus chat profiles.`,
    );
  }
  const [match] = matches;
  if (!match) throw new CliError(`no profile "${selector}"${where}. See nexus chat profiles.`);
  return match;
}

export function profileName(profile: Pick<AgentProfile, "id" | "name">): string {
  return profile.name.trim() || (isDefaultProfileId(profile.id) ? "default" : profile.id);
}

export function localProfile(
  ctx: CliContext,
  selector: string,
  agent: ChatAgent | undefined,
): AgentProfile {
  const config = ctx.services.profileConnections.config();
  const all = (agent ? [agent] : PROFILE_AGENTS).flatMap((a) => profilesOf(config, a));
  const named = all.map((profile) => ({ id: profile.id, name: profileName(profile), profile }));
  return pickProfile(named, selector, " on this computer").profile;
}

export function profileSelector(flags: FlagValues): string | undefined {
  if (flags.profile === undefined) return undefined;
  const selector = typeof flags.profile === "string" ? flags.profile.trim() : "";
  if (!selector || selector.length > 64) {
    throw new CliUsageError("--profile takes a profile name or id of up to 64 characters");
  }
  return selector;
}

function modelText(model: ProfileModelView, connection: ProfileConnectionView): string {
  const parts = [oneLine(model.id, 256)];
  if (model.label) parts.push(JSON.stringify(oneLine(model.label, 128)));
  if (model.id === connection.defaultModel) parts.push("default");
  if (model.id === connection.lightModel) parts.push("light");
  if (model.contextWindow !== undefined) parts.push(`context ${model.contextWindow}`);
  if (model.reasoning) parts.push(`reasoning ${oneLine(model.reasoning, 16)}`);
  return `  Model ${parts.join(" · ")}`;
}

function advancedText(advanced: NonNullable<ProfileConnectionView["advanced"]>): string {
  const parts: string[] = [];
  if (advanced.timeoutMs !== undefined) parts.push(`timeout ${advanced.timeoutMs} ms`);
  if (advanced.maxOutputTokens !== undefined) parts.push(`max output ${advanced.maxOutputTokens}`);
  if (advanced.disableExperimentalBetas !== undefined)
    parts.push(`experimental betas ${advanced.disableExperimentalBetas ? "off" : "on"}`);
  if (advanced.retries !== undefined) parts.push(`retries ${advanced.retries}`);
  if (advanced.streamIdleTimeoutMs !== undefined)
    parts.push(`stream idle ${advanced.streamIdleTimeoutMs} ms`);
  if (advanced.headers?.length)
    parts.push(`headers ${advanced.headers.map((n) => oneLine(n, 128)).join(", ")}`);
  if (advanced.query?.length)
    parts.push(`query ${advanced.query.map((n) => oneLine(n, 128)).join(", ")}`);
  return `  Advanced ${parts.join(" · ")}`;
}

export function connectionText(rows: readonly ProfileRow[]): string {
  return rows
    .flatMap((row) => {
      const { connection } = row;
      if (!connection || connection.method === "account") return [];
      const head = [`${oneLine(row.name, 80)} (${oneLine(row.id, 64)})`, connection.method];
      if (connection.baseUrl) {
        const hidden = connection.baseUrlRedacted ? " (secrets hidden)" : "";
        head.push(`${oneLine(connection.baseUrl, 2048)}${hidden}`);
      } else if (connection.baseUrlRedacted) head.push("address hidden");
      if (connection.auth) head.push(oneLine(connection.auth, 32));
      if (connection.preset) head.push(`preset ${oneLine(connection.preset, 32)}`);
      if (row.hasKey !== undefined) head.push(row.hasKey ? "key saved" : "no key");
      const lines = [head.join(" · ")];
      for (const model of connection.models ?? []) lines.push(modelText(model, connection));
      if (connection.contextWindow !== undefined)
        lines.push(`  Context window ${connection.contextWindow} for every model`);
      if (connection.advanced) lines.push(advancedText(connection.advanced));
      return [lines.join("\n")];
    })
    .join("\n\n");
}

export function peerConnectionFields({
  color,
  connection,
  hasKey,
}: ProfileConnectionFields): ProfileConnectionFields {
  return {
    ...(color !== undefined ? { color } : {}),
    ...(connection !== undefined ? { connection: redactedConnectionView(connection) } : {}),
    ...(hasKey !== undefined ? { hasKey } : {}),
  };
}

export async function withLocalExtras(
  ctx: CliContext,
  rows: readonly ProfileRow[],
  withBehavior: boolean,
): Promise<ProfileRow[]> {
  const connections = ctx.services.profileConnections;
  const config = connections.config();
  const listed = await withProfileConnections(connections, rows);
  return Promise.all(
    listed.map(async (row) => {
      const profile = profilesOf(config, row.agent).find(({ id }) => id === row.id);
      return profile ? { ...row, ...(await profileExtras(profile, withBehavior)) } : row;
    }),
  );
}
