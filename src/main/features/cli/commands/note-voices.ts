import type { CliSpeakerChange, CliVoiceSuggestionAction } from "../../../../shared/cli/ui";
import { CliUsageError, exactArgs, type ParsedArgs } from "../args";
import { type CliContext, CliError, mayChange, resolveWorkspace } from "../context";
import { table } from "../format";

import { type CliCommand, output } from "../registry";
import {
  askPeerCli,
  changePeerCli,
  DEVICE_FLAG,
  deviceFlag,
  deviceRef,
  peerSessions,
  requirePeerCli,
  resolveDevice,
} from "../remote";
import { WORKSPACE_FLAG } from "./flags";

import { findNote, notePeer } from "./note-read";
import { RECORDING_FLAG } from "./note-write";

export function speakerCommand(
  verb: CliSpeakerChange["op"],
  args: string,
  summary: string,
  changeOf: (words: readonly string[], flags: ParsedArgs["flags"]) => CliSpeakerChange,
): CliCommand {
  return {
    path: ["note", "speaker", verb],
    args: `<note> ${args}`.trim(),
    summary,
    details: "Use the recording, speaker keys, and line ids from note transcript --json.",
    flags: {
      recording: RECORDING_FLAG,
      workspace: WORKSPACE_FLAG,
      device: DEVICE_FLAG,
      ...(verb === "regroup"
        ? {
            participants: {
              type: "string",
              value: "N|auto",
              description: "Target number of voices or automatic grouping",
            } as const,
          }
        : {}),
    },
    async run(ctx, { positionals: [selector, ...words], flags }) {
      if (!selector) throw new CliUsageError("missing <note>");
      const change = changeOf(words, flags);
      const peer = await notePeer(ctx, flags);
      if (peer) {
        const result = await changePeerCli(ctx, peer.device, "notes.speakers", {
          workspaceId: peer.workspace.id,
          note: selector,
          recording: flags.recording as string | undefined,
          change,
        });
        return output(`Updated the speakers in recording ${result.recordingId}.`, {
          ...result,
          device: deviceRef(peer.device),
        });
      }
      const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
      const note = await findNote(ctx, workspace.id, selector);
      await mayChange(ctx, workspace, {
        kind: "noteSpeakers",
        detail: note.title || note.id,
        body: [verb, ...words].join(" "),
      });
      const { recordingId } = await ctx.services.ui(
        "note.speakers",
        {
          workspaceId: workspace.id,
          noteId: note.id,
          recording: flags.recording as string | undefined,
          change,
        },
        5 * 60_000,
      );
      return output(`Updated the speakers in recording ${recordingId}.`, {
        noteId: note.id,
        recordingId,
      });
    },
  };
}

export function voiceSuggestions(op: "list" | "accept" | "reject"): CliCommand {
  return {
    path: ["note", "voice", "suggestions", op],
    args: op === "list" ? "<note>" : "<note> <speaker> <name>",
    summary:
      op === "list"
        ? "List remembered-name suggestions for a recording"
        : `${op === "accept" ? "Accept" : "Reject"} a remembered-name suggestion`,
    flags: { recording: RECORDING_FLAG, workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
    async run(ctx, { positionals, flags }) {
      const [selector, speaker, name] = exactArgs(
        positionals,
        ...(op === "list" ? ["note"] : ["note", "speaker", "name"]),
      );
      const action =
        op === "list"
          ? ({ op } as const)
          : { op, speaker: speaker as string, name: name as string };
      const recording = flags.recording as string | undefined;
      const peer = await notePeer(ctx, flags);
      const result = peer
        ? await peerSuggestions(ctx, peer, selector as string, recording, action)
        : await localSuggestions(ctx, flags, selector as string, recording, action);
      const text =
        op !== "list"
          ? `${op === "accept" ? "Accepted" : "Rejected"} ${name}.`
          : table(
              ["SPEAKER", "NAME"],
              result.suggestions.map((suggestion) => [suggestion.speaker, suggestion.name]),
            );
      return output(text || "No suggestions.", result, { records: result.suggestions });
    },
  };
}

async function peerSuggestions(
  ctx: CliContext,
  peer: NonNullable<Awaited<ReturnType<typeof notePeer>>>,
  note: string,
  recording: string | undefined,
  action: CliVoiceSuggestionAction,
) {
  const target = { workspaceId: peer.workspace.id, note, recording };
  const result =
    action.op === "list"
      ? await askPeerCli(ctx, peer.device, "notes.voiceSuggestions.list", target)
      : await changePeerCli(ctx, peer.device, "notes.voiceSuggestions.change", {
          ...target,
          action,
        });
  return { ...result, device: deviceRef(peer.device) };
}

async function localSuggestions(
  ctx: CliContext,
  flags: ParsedArgs["flags"],
  selector: string,
  recording: string | undefined,
  action: CliVoiceSuggestionAction,
) {
  const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
  const note = await findNote(ctx, workspace.id, selector);
  if (action.op !== "list")
    await mayChange(ctx, workspace, {
      kind: "noteSpeakers",
      detail: note.title || note.id,
      body: `${action.op} ${action.name}`,
    });
  const result = await ctx.services.ui(
    "note.voiceSuggestions",
    {
      workspaceId: workspace.id,
      noteId: note.id,
      recording,
      action,
    },
    5 * 60_000,
  );
  return { noteId: note.id, ...result };
}

export const voiceNamesList: CliCommand = {
  path: ["note", "voice", "list"],
  summary: "List remembered speaker names",
  flags: { device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const device = await resolveDevice(ctx, deviceFlag(flags));
    const result = device
      ? await askPeerCli(ctx, device, "notes.voiceNames.list", {})
      : await ctx.services.ui("note.voiceNames", { action: { op: "list" } });
    const { names } = result;
    return output(names.join("\n") || "No remembered names.", { names });
  },
};

export const voiceNamesDelete: CliCommand = {
  path: ["note", "voice", "delete"],
  args: "[name]",
  summary: "Forget one remembered voice or all remembered voices with user approval",
  flags: {
    all: { type: "boolean", description: "Forget all remembered voices" },
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [name] = flags.all === true ? exactArgs(positionals) : exactArgs(positionals, "name");
    if (name !== undefined && (!name.trim() || name.trim().length > 80))
      throw new CliUsageError("give a remembered name");
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      requirePeerCli(ctx, device);
      const workspace = (await peerSessions(ctx, device, ctx.signal)).workspaces[0];
      if (!workspace) throw new CliError(`no workspace on "${device.name}"`);
      await changePeerCli(ctx, device, "notes.voiceNames.delete", {
        workspaceId: workspace.id,
        name,
      });
      return output(
        name === undefined
          ? "Deleted all remembered voices."
          : `Deleted the remembered voice for ${name}.`,
        { name: name ?? null, device: deviceRef(device) },
      );
    }
    await ctx.services.askUser(
      {
        fromWorkspaceId: ctx.caller.workspaceId,
        fromTabId: ctx.caller.tabId,
        toWorkspaceId: ctx.caller.workspaceId,
        change: {
          kind: "voiceNamesDelete",
          detail: name ?? "all remembered names",
          eachTime: true,
        },
      },
      ctx.signal,
    );
    const result = await ctx.services.ui("note.voiceNames", {
      action: { op: "delete", ...(name !== undefined ? { name } : {}) },
    });
    return output(
      name === undefined
        ? "Deleted all remembered voices."
        : `Deleted the remembered voice for ${name}.`,
      result,
    );
  },
};
