import { exactArgs } from "../args";
import { resolveWorkspace } from "../context";
import { type CliCommand, output } from "../registry";
import {
  askPeerCli,
  DEVICE_FLAG,
  deviceFlag,
  deviceRef,
  peerWorkspace,
  requirePeerCli,
  resolveDevice,
} from "../remote";
import { chatAgentFlag } from "./chat";
import {
  AGENT_FLAG,
  connectionText,
  extrasText,
  type ProfileRow,
  peerConnectionFields,
  pickProfile,
  profileSelector,
  profileTable,
  withLocalExtras,
} from "./chat-profiles-view";
import { WORKSPACE_FLAG } from "./flags";

export const chatProfiles: CliCommand = {
  path: ["chat", "profiles"],
  summary: "List the profiles a Claude or Codex tab can use, with their connections",
  details:
    "Includes the profile selected by the workspace's rules for each agent. Names and ids can be used with chat new --profile.\n" +
    "Each profile shows its connection: method, address, auth header, models, the default and light\n" +
    "models, context windows and reasoning. API keys are never shown; hasKey says whether one is saved.\n" +
    "On this computer it also shows shared files and environment variable names, never their values;\n" +
    "--profile adds the behavior settings. Profiles belong to a computer: with --device, --workspace is\n" +
    "needed only for its workspace default, and only the connection is shown.\n" +
    "Change this computer's with chat profiles add (--from to copy one), edit and remove; chat\n" +
    "profiles default and rules choose which profile new tabs use.",
  flags: {
    agent: AGENT_FLAG,
    profile: { type: "string", value: "NAME", description: "Show one profile by name or id" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const agent = flags.agent === undefined ? undefined : chatAgentFlag(flags.agent, "claude");
    const selector = profileSelector(flags);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) requirePeerCli(ctx, device);
    const workspace = device
      ? flags.workspace === undefined
        ? undefined
        : await peerWorkspace(ctx, device, flags.workspace)
      : resolveWorkspace(ctx, flags.workspace as string | undefined);
    const params = {
      ...(workspace ? { workspaceId: workspace.id } : {}),
      ...(agent ? { agent } : {}),
    };
    let listed: ProfileRow[];
    if (device) {
      const connection = device.serves.includes("profiles.connection");
      const { profiles } = await askPeerCli(ctx, device, "profiles.list", {
        ...params,
        ...(connection ? { connection, ...(selector ? { profile: selector } : {}) } : {}),
      });
      listed = profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        agent: profile.agent,
        workspaceDefault: profile.workspaceDefault === true,
        ...peerConnectionFields(profile),
      }));
    } else {
      const { profiles } = await ctx.services.ui("chat.profiles", params);
      listed = profiles.map(({ id, name, agent, workspaceDefault, path }) => ({
        id,
        name,
        agent,
        workspaceDefault: workspaceDefault === true,
        ...(path !== undefined && !/^(?:[\\/]|[A-Za-z]:)/.test(path) ? { path } : {}),
      }));
    }
    const chosen = selector
      ? [pickProfile(listed, selector, device ? ` on "${device.name}"` : "")]
      : listed;
    const rows = device ? chosen : await withLocalExtras(ctx, chosen, selector !== undefined);
    const details = [connectionText(rows), device ? "" : extrasText(rows)]
      .filter(Boolean)
      .join("\n\n");
    return output(
      details ? `${profileTable(rows)}\n\n${details}` : profileTable(rows),
      {
        ...(workspace ? { workspaceId: workspace.id } : {}),
        profiles: rows,
        ...(device ? { device: deviceRef(device) } : {}),
      },
      { records: rows },
    );
  },
};
