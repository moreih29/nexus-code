import {
  type InstructionScope,
  workspaceInstructionTarget,
} from "../../../../shared/chat/instructions";
import { consentProfileLayer } from "../../../../shared/cli/consent-copy";
import type { CliChange } from "../../../../shared/cli/ui";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { CliUsageError, exactArgs } from "../args";
import { type CliContext, type CliDevice, CliError, resolveWorkspace } from "../context";
import { type CliCommand, output } from "../registry";
import {
  agentSenderOf,
  askDevice,
  changePeerCli,
  DEVICE_FLAG,
  deviceFlag,
  deviceRef,
  peerSessions,
  pickPeerWorkspace,
  requirePeerCli,
  resolveDevice,
} from "../remote";
import { mayExecute } from "../sandbox";
import { chatAgentFlag, checkedInstructions, readInstructionsFile } from "./chat";
import { WORKSPACE_FLAG } from "./flags";

const INSTRUCTION_PROFILE_FLAG = {
  type: "string",
  value: "PROFILE",
  description: "A profile id or name from nexus chat profiles",
} as const;

async function instructionProfile(
  ctx: CliContext,
  device: CliDevice | null,
  selector: string,
  agent?: ChatAgent,
) {
  const filter = agent ? { agent } : {};
  const { profiles } = device
    ? await askDevice(ctx, device, "profiles.list", filter, ctx.signal)
    : await ctx.services.ui("chat.profiles", filter);
  const exact = profiles.find((profile) => profile.id === selector);
  if (exact) return consentProfileLayer(exact, profiles);
  const wanted = selector.trim().toLowerCase();
  const [match, ...others] = profiles.filter(
    ({ id, name }) => id.toLowerCase() === wanted || name.toLowerCase() === wanted,
  );
  if (others.length > 0)
    throw new CliError(
      `more than one profile matches "${selector}". Use its id from nexus chat profiles.`,
    );
  if (!match)
    throw new CliError(
      `no ${agent ? `${agent} ` : ""}profile "${selector}". See nexus chat profiles.`,
    );
  return consentProfileLayer(match, profiles);
}

export const settingsInstructions: CliCommand = {
  path: ["settings", "instructions", "show"],
  summary: "Show the instruction layers for a new chat and their combined text",
  details:
    "The profile comes from the workspace's rules unless you give --profile. The agent defaults to Claude " +
    "or to the selected profile's agent. With --device, --workspace defaults to that computer's first listed workspace.",
  flags: {
    workspace: WORKSPACE_FLAG,
    agent: { type: "string", value: "AGENT", description: "claude or codex" },
    profile: INSTRUCTION_PROFILE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const selector = flags.workspace as string | undefined;
    const device = await resolveDevice(ctx, deviceFlag(flags));
    let workspaceId: string;
    if (device) {
      requirePeerCli(ctx, device, "settings.instructions");
      const { workspaces } = await peerSessions(ctx, device, ctx.signal);
      const workspace =
        selector === undefined ? workspaces[0] : pickPeerWorkspace(device, workspaces, selector);
      if (!workspace) throw new CliError(`no workspace on "${device.name}"`);
      workspaceId = workspace.id;
    } else {
      workspaceId = resolveWorkspace(ctx, selector).id;
    }
    const agent = flags.agent === undefined ? undefined : chatAgentFlag(flags.agent, "claude");
    const profile =
      typeof flags.profile === "string"
        ? await instructionProfile(ctx, device, flags.profile, agent)
        : undefined;
    const target = {
      workspaceId,
      agent: profile?.agent ?? agent ?? "claude",
      ...(profile ? { profileId: profile.id } : {}),
    };
    const result = device
      ? await askDevice(
          ctx,
          device,
          "settings.instructions",
          { ...target, from: await agentSenderOf(ctx) },
          ctx.signal,
        )
      : await ctx.services.ui("settings.instructions", target);
    const sources = result.layers.map((layer) => `- ${layer.title}${layer.text ? "" : " (empty)"}`);
    const text = ["Sources, in order:", ...sources, "", result.instructions || "(no instructions)"];
    return output(text.join("\n"), {
      ...target,
      ...result,
      ...(device ? { device: deviceRef(device) } : {}),
    });
  },
};

export const settingsInstructionsSet: CliCommand = {
  path: ["settings", "instructions", "set"],
  args: "<all|claude|codex|profile|workspace>",
  summary: "Replace or clear a persistent instruction layer",
  details:
    "All, Claude, Codex, and profile changes need approval each time. Give --profile for the profile layer. " +
    "Workspace changes follow the workspace policy.",
  flags: {
    file: {
      type: "string",
      value: "FILE",
      description: "Read the new layer from UTF-8 FILE or - for stdin",
    },
    clear: { type: "boolean", description: "Clear the layer" },
    profile: INSTRUCTION_PROFILE_FLAG,
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { flags, positionals }) {
    const [layer] = exactArgs(positionals, "layer") as [string];
    if (
      layer !== "all" &&
      layer !== "claude" &&
      layer !== "codex" &&
      layer !== "profile" &&
      layer !== "workspace"
    )
      throw new CliUsageError("choose all, claude, codex, profile, or workspace");
    if (flags.workspace !== undefined && layer !== "workspace")
      throw new CliUsageError("--workspace goes with the workspace layer");
    const profileSelector = typeof flags.profile === "string" ? flags.profile : "";
    if (layer === "profile" && !profileSelector.trim())
      throw new CliUsageError("give --profile for the profile layer");
    if (layer !== "profile" && flags.profile !== undefined)
      throw new CliUsageError("--profile goes with the profile layer");
    const file = typeof flags.file === "string" ? flags.file : undefined;
    if ((file !== undefined) === (flags.clear === true))
      throw new CliUsageError("give --file or --clear");
    const text =
      file === "-"
        ? checkedInstructions(ctx.invocation.stdin ?? "")
        : file === undefined
          ? ""
          : await readInstructionsFile(ctx, file);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device)
      requirePeerCli(ctx, device, layer === "profile" ? "settings.instructions" : undefined);
    const edit =
      layer === "profile"
        ? ({ layer, profile: await instructionProfile(ctx, device, profileSelector) } as const)
        : ({ layer } as const);
    if (device) {
      const { workspaces } = await peerSessions(ctx, device, ctx.signal);
      const requested =
        layer === "workspace"
          ? pickPeerWorkspace(device, workspaces, flags.workspace as string | undefined)
          : workspaces[0];
      if (!requested) throw new CliError(`no workspace on "${device.name}"`);
      const workspace =
        layer === "workspace" ? workspaceInstructionTarget(requested, workspaces) : requested;
      if (!workspace) throw new CliError(`no parent workspace for "${requested.name}"`);
      const target =
        edit.layer === "profile" ? { layer: edit.layer, profileId: edit.profile.id } : edit;
      await changePeerCli(ctx, device, "settings.instructions.set", {
        workspaceId: workspace.id,
        ...target,
        text,
      });
      const destination = layer === "workspace" ? ` for "${workspace.name}"` : "";
      return output(`Updated the ${layer} instruction layer${destination} on "${device.name}".`, {
        ...target,
        device: deviceRef(device),
        ...(layer === "workspace"
          ? { workspaceId: workspace.id, workspaceName: workspace.name }
          : {}),
        text,
      });
    }
    const requested = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const workspace =
      layer === "workspace"
        ? workspaceInstructionTarget(requested, ctx.services.listWorkspaces())
        : requested;
    if (!workspace) throw new CliError(`no parent workspace for "${requested.name}"`);
    const scope: InstructionScope =
      edit.layer === "profile"
        ? { kind: "profile", id: edit.profile.id }
        : edit.layer === "workspace"
          ? { kind: "workspace", id: workspace.id }
          : edit.layer === "all"
            ? { kind: "all" }
            : { kind: "agent", agent: edit.layer };
    const change: CliChange = {
      kind: "instructionsEdit",
      instructionEdit: {
        layer:
          edit.layer === "profile"
            ? edit.profile
            : edit.layer === "workspace"
              ? { kind: "workspace", name: workspace.name }
              : edit.layer === "all"
                ? { kind: "all" }
                : { kind: "agent", agent: edit.layer },
        clear: !text,
      },
      body: text,
    };
    const shared = layer !== "workspace";
    await mayExecute(
      ctx,
      workspace,
      {
        ...change,
        ...(shared ? { eachTime: true } : {}),
      },
      { alwaysAsk: shared },
    );
    await ctx.services.ui("settings.instructions.set", { scope, text });
    const target = layer === "workspace" ? ` for "${workspace.name}"` : "";
    return output(`${text ? "Updated" : "Cleared"} the ${layer} instruction layer${target}.`, {
      scope,
      ...(layer === "workspace" ? { workspaceName: workspace.name } : {}),
      text,
    });
  },
};
