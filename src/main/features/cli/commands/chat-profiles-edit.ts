import { BEHAVIOR_FILE } from "../../../../shared/agent-profiles/behavior";
import {
  type AgentProfile,
  isDefaultProfileId,
  PROFILE_COLORS,
  profilesOf,
} from "../../../../shared/agent-profiles/profiles";
import type { ProfileEditLine } from "../../../../shared/cli/consent-copy";
import { unshareBehaviorFile, writeBehavior } from "../../agent-profiles/behavior";
import { ProfileValidationError } from "../../agent-profiles/connection-save";
import { profileConnectionView } from "../../agent-profiles/connection-view";
import { prepareLocalProfile } from "../../agent-profiles/local";
import { CliUsageError } from "../args";
import { CliError } from "../context";
import { oneLine } from "../format";
import { onAppMachine } from "../paths";
import { type CliCommand, output } from "../registry";
import { chatAgentFlag } from "./chat";
import { CONNECTION_FLAGS, validateNew } from "./chat-profiles-add";
import { advancedEdit } from "./chat-profiles-advanced";
import { ADVANCED_FLAGS, checkStdin } from "./chat-profiles-advanced-flags";
import {
  arrow,
  connectionLines,
  NOTE_FIELDS,
  PATCH_FLAGS,
  patchedConnection,
  renamePairs,
} from "./chat-profiles-edit-support";
import { listFlag, profileConnection, readKey } from "./chat-profiles-flags";
import {
  AGENT_FLAG,
  connectionText,
  extrasText,
  localProfile,
  type ProfileRow,
  profileExtras,
  profileName,
  profileTable,
} from "./chat-profiles-view";

export const chatProfilesEdit = {
  path: ["chat", "profiles", "edit"],
  summary: "Change an agent profile on this computer with the user's approval",
  args: "<profile>",
  details:
    "Give the profile's name or id (--agent when a Claude and a Codex profile share it) and the\n" +
    "settings to change. A custom connection keeps what you do not name: --add-model,\n" +
    "--remove-model and --rename-model OLD=NEW change its list, or --model replaces it. --reasoning,\n" +
    "--context-window and --label take auto (or empty text) to clear; --light-model auto uses the\n" +
    "default model. --method switches the connection and takes the add flags. Give a new key with\n" +
    "--key-file FILE or - for stdin, or --remove-key. A key stays with the address and auth header\n" +
    "it was saved for, so changing either needs the key again.\n" +
    "Environment variables, extra headers and query parameters come only from files (or - for\n" +
    "stdin): --env-file takes KEY=VALUE lines, --header-file Name: value lines, --query-file\n" +
    "name=value lines. They add to or replace what is set; --unset-env, --unset-header and\n" +
    "--unset-query NAME remove one. Values are never printed; the approval names them only.\n" +
    "Codex gets query values on its process command line, which other users can list; keep\n" +
    "secrets in headers, which go through its environment.\n" +
    "--share and --unshare NAME choose the files linked from the default folder, as in Settings;\n" +
    "--unshare settings.json or config.toml keeps a profile-only copy, as Settings does.\n" +
    "--behavior ID=VALUE sets the profile's settings.json or config.toml, as Settings › Behavior\n" +
    "does: on/off for switches, the choices Settings offers, default to clear. The approval marks\n" +
    "a change that loosens permissions or the sandbox. New tabs use it. The folder is set when the\n" +
    "profile is made (chat profiles add --dir).",
  flags: {
    agent: AGENT_FLAG,
    name: { type: "string", value: "NAME", description: "New profile name" },
    color: { type: "string", value: "COLOR", description: PROFILE_COLORS.join(", ") },
    ...CONNECTION_FLAGS,
    method: {
      type: "string",
      value: "METHOD",
      description: "Switch to account, api-key, or custom",
    },
    preset: {
      type: "string",
      value: "ID",
      description: "A preset (sets its address and auth), or none",
    },
    model: {
      type: "string",
      value: "ID",
      description: "Replace the model list (repeatable)",
      repeat: true,
    },
    "add-model": {
      type: "string",
      value: "ID",
      description: "Add a model (repeatable)",
      repeat: true,
    },
    "remove-model": {
      type: "string",
      value: "ID",
      description: "Remove a model (repeatable)",
      repeat: true,
    },
    "rename-model": {
      type: "string",
      value: "OLD=NEW",
      description: "Change a model's ID, keeping its settings (repeatable)",
      repeat: true,
    },
    "light-model": {
      type: "string",
      value: "ID",
      description: "Claude's light model from the list, or auto",
    },
    "remove-key": { type: "boolean", description: "Delete the saved API key" },
    ...ADVANCED_FLAGS,
  },
  async run(ctx, { flags, positionals }, { windows = process.platform === "win32" } = {}) {
    const [selector, ...extra] = positionals;
    if (selector === undefined || extra.length) throw new CliUsageError("Give one <profile>");
    if (!onAppMachine(ctx)) throw new CliError("Run this command in a local workspace");
    checkStdin(flags);
    const agentFilter =
      flags.agent === undefined ? undefined : chatAgentFlag(flags.agent, "claude");
    const profile = localProfile(ctx, selector, agentFilter);
    const { agent } = profile;
    const lines: ProfileEditLine[] = [];
    let name = profile.name;
    if (flags.name !== undefined) {
      name = typeof flags.name === "string" ? flags.name.trim() : "";
      const empty = !name && !isDefaultProfileId(profile.id);
      if (empty || name.length > 40 || /\p{Cc}/u.test(name)) {
        throw new CliUsageError("Give a --name of 1 to 40 characters without control characters");
      }
      if (name !== profile.name) {
        lines.push({
          field: "name",
          value: arrow(profileName(profile), profileName({ id: profile.id, name })),
        });
      }
    }
    let color = profile.color;
    if (flags.color !== undefined) {
      if (!PROFILE_COLORS.some((value) => value === flags.color)) {
        throw new CliUsageError(`--color must be one of ${PROFILE_COLORS.join(", ")}`);
      }
      color = flags.color as string;
      if (color !== profile.color)
        lines.push({ field: "color", value: arrow(profile.color, color) });
    }
    const method = profile.connection?.method ?? "account";
    const switching = flags.method !== undefined && flags.method !== method;
    const patching = PATCH_FLAGS.some((flag) => flags[flag] !== undefined);
    let connection = profile.connection;
    if (switching) {
      if (["add-model", "remove-model", "rename-model"].some((flag) => flags[flag] !== undefined)) {
        throw new CliUsageError(
          "--method takes the flags of profiles add: give the models with --model",
        );
      }
      connection = profileConnection(agent, flags);
    } else if (patching) {
      if (profile.connection?.method !== "custom") {
        throw new CliUsageError(
          "Address, authentication header, and model flags require a custom connection",
        );
      }
      connection = patchedConnection(agent, profile.connection, flags);
    }
    const renamed =
      patching && profile.connection?.method === "custom"
        ? new Map(
            renamePairs(
              listFlag(flags["rename-model"]),
              profile.connection.models.map(({ id }) => id),
            ).map(([from, to]) => [to, from]),
          )
        : undefined;
    lines.push(...connectionLines(agent, profile.connection, connection, renamed));
    const keyFile = typeof flags["key-file"] === "string" ? flags["key-file"] : undefined;
    const removeKey = flags["remove-key"] === true;
    const nextMethod = connection?.method ?? "account";
    if (keyFile !== undefined && removeKey) {
      throw new CliUsageError("Give --key-file or --remove-key, not both");
    }
    if (keyFile !== undefined && nextMethod === "account") {
      throw new CliUsageError("--key-file requires an API connection");
    }
    if (removeKey && nextMethod !== "custom") {
      throw new CliUsageError(
        "--remove-key is for custom connections; an API key profile needs its key",
      );
    }
    if (nextMethod === "api-key" && method !== "api-key" && keyFile === undefined) {
      throw new CliUsageError("--method api-key requires --key-file");
    }
    if (keyFile !== undefined) lines.push({ field: "key", change: "replaced" });
    if (removeKey) lines.push({ field: "key", change: "removed" });
    const base: AgentProfile = { ...profile, name, color };
    if (connection) base.connection = connection;
    else delete base.connection;
    const advanced = await advancedEdit(ctx, profile, base, flags, { windows });
    lines.push(...advanced.lines);
    if (!lines.length)
      throw new CliUsageError("Nothing to change. See nexus chat profiles edit --help");
    const edited = advanced.profile;
    const next = validateNew(() => ctx.services.profileConnections.checkEdit(edited));
    const key =
      keyFile === undefined ? (removeKey ? null : undefined) : await readKey(ctx, keyFile);
    const before = JSON.stringify(profile);
    await ctx.services.askUser(
      {
        fromWorkspaceId: ctx.caller.workspaceId,
        fromTabId: ctx.caller.tabId,
        toWorkspaceId: ctx.caller.workspaceId,
        change: {
          kind: "profileEdit",
          detail: profileName(profile),
          profileEdit: { agent, lines },
          eachTime: true,
        },
      },
      ctx.signal,
    );
    ctx.signal?.throwIfAborted();
    const connections = ctx.services.profileConnections;
    const now = profilesOf(connections.config(), agent).find(({ id }) => id === profile.id);
    if (JSON.stringify(now) !== before) {
      throw new CliError("The profile changed while waiting for approval; run the command again");
    }
    if (advanced.copyBehaviorFile) {
      await unshareBehaviorFile(profile).catch(() => {
        throw new CliError(
          `Could not make a profile-only copy of ${BEHAVIOR_FILE[agent]}; nothing was saved`,
        );
      });
    }
    if (advanced.behavior) {
      const written = await writeBehavior(
        profile,
        advanced.behavior.version,
        advanced.behavior.changes,
      ).catch((error: Error) => ({ status: "broken" as const, message: error.message }));
      if (written.status === "conflict") {
        throw new CliError(
          "The profile's behavior file changed while waiting for approval; nothing was saved",
        );
      }
      if (written.status !== "saved") {
        throw new CliError("Could not save the behavior settings; nothing else was saved");
      }
    }
    try {
      await connections.save({ profile: next, ...(key !== undefined ? { key } : {}) });
    } catch (error) {
      if (error instanceof ProfileValidationError) throw new CliUsageError(error.message);
      throw new CliError("Could not save the agent profile");
    }
    const failed =
      lines.some(({ field }) => field === "shared") && !isDefaultProfileId(next.id)
        ? await prepareLocalProfile(next).then(
            (done) => done.failed,
            () => [...(next.shared ?? [])],
          )
        : [];
    const hasKey = await connections.keyPresent(next).catch(() => undefined);
    const row: ProfileRow = {
      id: next.id,
      name: profileName(next),
      agent,
      workspaceDefault: false,
      color: next.color,
      connection: profileConnectionView(next),
      ...(hasKey !== undefined ? { hasKey } : {}),
      ...(await profileExtras(next, advanced.behavior !== undefined)),
    };
    const moved =
      key === undefined &&
      before !== JSON.stringify(next) &&
      lines.some(({ field }) => field === "address" || field === "auth") &&
      hasKey === false;
    const note = [
      ...(moved
        ? [
            "The saved API key stays with the old address and auth header; give it again with --key-file.",
          ]
        : []),
      ...(failed.length ? [`Could not link ${failed.join(", ")} from the default folder.`] : []),
    ].join(" ");
    const changed = [
      ...new Set(lines.map(({ field }) => field).filter((field) => !NOTE_FIELDS.has(field))),
    ];
    const details = [connectionText([row]), extrasText([row])].filter(Boolean).join("\n\n");
    return output([profileTable([row]), details, note].filter(Boolean).join("\n\n"), {
      ...row,
      changed,
      ...(note ? { note } : {}),
    });
  },
} satisfies CliCommand;

export const chatProfilesRemove = {
  path: ["chat", "profiles", "remove"],
  summary: "Remove an agent profile on this computer with the user's approval",
  args: "<profile>",
  details:
    "Give the profile's name or id (--agent when a Claude and a Codex profile share it). As in\n" +
    "Settings, its folder with the sign-ins and history in it stays, workspace rules and defaults\n" +
    "that chose it fall back, and its saved API key is deleted. Open tabs are not closed.\n" +
    "The default profile cannot be removed.",
  flags: { agent: AGENT_FLAG },
  async run(ctx, { flags, positionals }) {
    const [selector, ...extra] = positionals;
    if (selector === undefined || extra.length) throw new CliUsageError("Give one <profile>");
    if (!onAppMachine(ctx)) throw new CliError("Run this command in a local workspace");
    const agentFilter =
      flags.agent === undefined ? undefined : chatAgentFlag(flags.agent, "claude");
    const profile = localProfile(ctx, selector, agentFilter);
    if (isDefaultProfileId(profile.id)) {
      throw new CliUsageError("The default profile cannot be removed");
    }
    const name = profileName(profile);
    const before = JSON.stringify(profile);
    await ctx.services.askUser(
      {
        fromWorkspaceId: ctx.caller.workspaceId,
        fromTabId: ctx.caller.tabId,
        toWorkspaceId: ctx.caller.workspaceId,
        change: {
          kind: "profileRemove",
          detail: name,
          profileRemove: { agent: profile.agent, folder: profile.dir },
          eachTime: true,
        },
      },
      ctx.signal,
    );
    ctx.signal?.throwIfAborted();
    const connections = ctx.services.profileConnections;
    const now = profilesOf(connections.config(), profile.agent).find(({ id }) => id === profile.id);
    if (JSON.stringify(now) !== before) {
      throw new CliError("The profile changed while waiting for approval; run the command again");
    }
    try {
      connections.remove(profile.id);
    } catch (error) {
      if (error instanceof ProfileValidationError) throw new CliUsageError(error.message);
      throw new CliError("Could not remove the agent profile");
    }
    return output(
      `Removed the ${profile.agent} profile "${oneLine(name, 80)}" (${profile.id}). Its folder ${profile.dir} stays.`,
      { id: profile.id, name, agent: profile.agent, path: profile.dir, removed: true },
    );
  },
} satisfies CliCommand;
