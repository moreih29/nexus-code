import type { RpcResult } from "../../../../../packages/remote-protocol/src";
import { clockOf, transcriptLinesForCli } from "../../../../shared/notes/transcript-edits";
import { transcriptMarkdown } from "../../../../shared/notes/transcript-markdown";
import {
  type NoteContent,
  type NoteSummary,
  noteStorageBytes,
  noteStorageWhere,
} from "../../../../shared/notes/types";
import { formatBytes } from "../../../../shared/util/format-bytes";
import { noteMarkdown } from "../../notes/store";
import { type AskNotes, readWholeNote, readWholeTranscript } from "../../remote/peer-notes";
import { CliUsageError, exactArgs, type ParsedArgs } from "../args";
import { type CliContext, CliError, mayChange, pick, resolveWorkspace } from "../context";
import { ago, oneLine, table } from "../format";
import { onAppMachine } from "../paths";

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
import { WORKSPACE_FLAG } from "./flags";

export function when(at: number, now: number): string {
  if (now - at < 48 * 3600 * 1000) return ago(at, now);
  return new Date(at).toISOString().slice(0, 10);
}

export const NOTE_ARG_HELP =
  "A note is named by its id, an id prefix, or its title (as nexus note list shows them).";

export function contentsOf(note: Pick<NoteSummary, "counts" | "recording">): string {
  const { sketches, files, images, todos, todosDone } = note.counts;
  const parts: string[] = [];
  if (note.recording) parts.push(`recording ${clockOf(note.recording.ms)}`);
  if (todos) parts.push(`to-dos ${todosDone}/${todos}`);
  if (sketches) parts.push(`${sketches} sketch${sketches === 1 ? "" : "es"}`);
  if (files) parts.push(`${files} file${files === 1 ? "" : "s"}`);
  if (images) parts.push(`${images} image${images === 1 ? "" : "s"}`);
  return parts.join(", ") || "text";
}

export async function findNote(
  ctx: CliContext,
  workspaceId: string,
  selector: string,
): Promise<NoteContent> {
  const notes = await ctx.services.notes.list(workspaceId);
  const found = pick(
    notes,
    selector,
    (n) => n.id,
    (n) => n.title,
    "note",
  );
  return ctx.services.notes.read(workspaceId, found.id);
}

function askNotes(ctx: CliContext, device: Parameters<typeof askPeerCli>[1]): AskNotes {
  return (method, params) => askPeerCli(ctx, device, method, params);
}

export async function notePeer(ctx: CliContext, flags: ParsedArgs["flags"]) {
  const device = await resolveDevice(ctx, deviceFlag(flags));
  if (!device) return null;
  requirePeerCli(ctx, device);
  return { device, workspace: await peerWorkspace(ctx, device, flags.workspace) };
}

export const list: CliCommand = {
  path: ["note", "list"],
  summary: "List the workspace's notes, newest first",
  details:
    "Notes are kept by the app (not in the workspace's folder), by where the workspace's\n" +
    "folder is. Read one with nexus note read.",
  flags: { workspace: WORKSPACE_FLAG, device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const peer = await notePeer(ctx, flags);
    if (peer) {
      const { notes } = await askPeerCli(ctx, peer.device, "notes.list", {
        workspaceId: peer.workspace.id,
      });
      const text = table(
        ["ID", "TITLE", "UPDATED"],
        notes.map((note) => [
          note.id,
          oneLine(note.title || "(untitled)", 50),
          when(note.updatedAt, ctx.services.clock.now()),
        ]),
      );
      return output(text || `No notes in ${peer.workspace.name}.`, {
        device: deviceRef(peer.device),
        notes,
      });
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const notes = await ctx.services.notes.list(workspace.id);
    if (notes.length === 0) return output(`No notes in ${workspace.name}.`, { notes });
    const now = ctx.services.clock.now();
    return output(
      table(
        ["ID", "TITLE", "UPDATED", "HAS"],
        notes.map((n) => [
          n.id,
          oneLine(n.title || "(untitled)", 50),
          when(n.updatedAt, now),
          contentsOf(n),
        ]),
      ),
      { notes },
    );
  },
};

export const read: CliCommand = {
  path: ["note", "read"],
  summary: "Print a note as Markdown",
  args: "<note>",
  details:
    `${NOTE_ARG_HELP}\n` +
    "Its sketches, images and files are linked by their place in the note's folder\n" +
    "(sketches/, screens/, materials/); in a terminal on the app's machine the folder's\n" +
    "path is printed after it, and nexus note path prints it alone. A note with\n" +
    "recordings has what was said in them after it, a voice and a time to a line.",
  flags: {
    transcript: { type: "boolean", description: "Only what was said in its recordings" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "note") as [string];
    const peer = await notePeer(ctx, flags);
    if (peer) {
      const { recordings: _recordings, ...note } = await readWholeNote(
        askNotes(ctx, peer.device),
        peer.device.schema,
        {
          workspaceId: peer.workspace.id,
          note: selector,
          transcriptOnly: flags.transcript === true,
        },
      );
      const text =
        flags.transcript === true
          ? note.transcript || `${named(note)} has no recordings.`
          : `${note.markdown || "(empty note)\n"}${note.transcript ? `\n---\n\n${note.transcript}` : ""}`;
      return output(text.trimEnd(), { device: deviceRef(peer.device), ...note });
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const note = await findNote(ctx, workspace.id, selector);
    if (flags.transcript === true) {
      const said = transcriptMarkdown(
        await ctx.services.notes.transcript(workspace.id, note.id),
        note.title,
      );
      return output(said.replace(/\n$/, "") || `${note.title || note.id} has no recordings.`, {
        id: note.id,
        title: note.title,
        transcript: said,
      });
    }
    const markdown = noteMarkdown(note);
    const local = onAppMachine(ctx);
    const { sketches, files, images } = note.counts;
    const transcript = note.recording
      ? transcriptMarkdown(await ctx.services.notes.transcript(workspace.id, note.id), note.title)
      : "";
    const footer =
      local && sketches + files + images > 0 ? `\n<!-- The note's files: ${note.dir} -->\n` : "";
    const text = `${markdown || "(empty note)\n"}${transcript ? `\n---\n\n${transcript}` : ""}${footer}`;
    return output(text.replace(/\n$/, ""), {
      id: note.id,
      title: note.title,
      updatedAt: note.updatedAt,
      markdown,
      ...(transcript ? { transcript } : {}),
      ...(local ? { dir: note.dir } : {}),
    });
  },
};

export const noteTranscript: CliCommand = {
  path: ["note", "transcript"],
  summary: "List the lines and speakers of a note's recordings",
  args: "<note>",
  details: `${NOTE_ARG_HELP} Times are milliseconds from the start of each recording.`,
  flags: {
    recording: { type: "string", value: "ID", description: "Only this recording (id or prefix)" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "note") as [string];
    const recordingId = typeof flags.recording === "string" ? flags.recording : undefined;
    const peer = await notePeer(ctx, flags);
    if (peer) {
      const note = await readWholeTranscript(askNotes(ctx, peer.device), peer.device.schema, {
        workspaceId: peer.workspace.id,
        note: selector,
        recording: recordingId,
      });
      return transcriptOutput({ device: deviceRef(peer.device), ...note });
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const note = await findNote(ctx, workspace.id, selector);
    const { recordings } = await ctx.services.notes.transcript(workspace.id, note.id);
    const wanted =
      recordingId !== undefined
        ? [
            pick(
              recordings,
              recordingId,
              (r) => r.id,
              (r) => r.id,
              "recording",
            ),
          ]
        : recordings;
    const shown = wanted.map((recording) => ({
      id: recording.id,
      startedAt: recording.startedAt,
      participants: recording.participantCount ?? "auto",
      lines: transcriptLinesForCli(recording),
    }));
    return transcriptOutput({ id: note.id, title: note.title, recordings: shown });
  },
};

function transcriptOutput(
  note: RpcResult<"notes.transcript"> & { device?: ReturnType<typeof deviceRef> },
) {
  const text = note.recordings
    .map((recording) =>
      [
        `Recording ${recording.id}`,
        ...recording.lines.map(
          (line) =>
            `  ${line.id} [${clockOf(line.startMs)}] ${line.speakerName ?? line.speakerLabel}: ${line.text}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");
  return output(text || `${named(note)} has no recordings.`, note, {
    records: note.recordings,
    utf8Json: true,
  });
}

export const notePath: CliCommand = {
  path: ["note", "path"],
  summary: "Print the folder a note's files are kept in",
  args: "<note>",
  details:
    `${NOTE_ARG_HELP}\n` +
    "The folder is on the machine the app runs on: a terminal of an SSH or WSL workspace\n" +
    "cannot open it; read the note with nexus note read there.",
  flags: { workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "note");
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    if (!onAppMachine(ctx))
      throw new CliError(
        "the note's folder is on the app's machine, not where this terminal is: use nexus note read",
      );
    const note = await findNote(ctx, workspace.id, selector as string);
    return output(note.dir, { id: note.id, dir: note.dir });
  },
};

export function named(note: { readonly id: string; readonly title: string }): string {
  return note.title ? `"${note.title}" (${note.id})` : note.id;
}

export const noteRename: CliCommand = {
  path: ["note", "rename"],
  args: "<note> <title...>",
  summary: "Change a note's title",
  flags: { workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals: [selector, ...words], flags }) {
    const title = words.join(" ").trim();
    if (!selector || !title) throw new CliUsageError("give a note and a title");
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const note = await findNote(ctx, workspace.id, selector);
    await mayChange(ctx, workspace, {
      kind: "noteWrite",
      detail: note.title || note.id,
      body: title,
    });
    const result = await ctx.services.ui("note.rename", {
      workspaceId: workspace.id,
      noteId: note.id,
      title,
    });
    return output(`Renamed ${note.id} to "${result.title}".`, { id: note.id, ...result });
  },
};

export const noteStorage: CliCommand = {
  path: ["note", "storage"],
  summary: "Show the notes and bytes stored at each workspace location",
  async run(ctx, { positionals }) {
    exactArgs(positionals);
    const { entries } = await ctx.services.ui("note.storage", {});
    return output(
      table(
        ["LOCATION", "NOTES", "BYTES", "PATH"],
        entries.map((entry) => [
          entry.location.label,
          String(entry.notes),
          String(noteStorageBytes(entry)),
          noteStorageWhere(entry),
        ]),
      ) || "No notes stored.",
      { entries },
      { records: entries },
    );
  },
};

export const noteStorageRemove: CliCommand = {
  path: ["note", "storage", "remove"],
  summary: "Delete every note of a storage location, as Settings › Notes does, with approval",
  args: "<location>",
  details:
    "Give its name, path or key, as nexus note storage --json shows them. As in Settings, the\n" +
    "location's notes, recordings and files move to the Trash, even when a workspace still uses\n" +
    "it; that workspace starts with no notes. The user approves each time, seeing the location,\n" +
    "how many notes go and how many workspaces use it.",
  async run(ctx, { positionals }) {
    const [location] = exactArgs(positionals, "location") as [string];
    const plan = await ctx.services.ui("note.storage.remove", { location });
    const { entry } = plan;
    const bytes = noteStorageBytes(entry);
    const size = formatBytes(bytes, "notes");
    const used = entry.workspaceIds?.length ?? 0;
    await ctx.services.askUser(
      {
        fromWorkspaceId: ctx.caller.workspaceId,
        fromTabId: ctx.caller.tabId,
        toWorkspaceId: ctx.caller.workspaceId,
        change: {
          kind: "noteStorageRemove",
          detail: entry.location.label,
          settingsEdit: {
            lines: [
              { field: "location", to: noteStorageWhere(entry) },
              { field: "notes", count: entry.notes, size },
              ...(used > 0 ? [{ field: "workspaces", count: used } as const] : []),
            ],
          },
          eachTime: true,
        },
      },
      ctx.signal,
    );
    ctx.signal?.throwIfAborted();
    await ctx.services.ui("note.storage.remove", {
      location: entry.location.key,
      approved: true,
      before: plan.snapshot,
    });
    return output(
      `Moved ${entry.notes} note${entry.notes === 1 ? "" : "s"} (${size}) of "${oneLine(entry.location.label, 80)}" to the Trash.`,
      { location: entry.location, notes: entry.notes, bytes, removed: true },
    );
  },
};

export const noteNew: CliCommand = {
  path: ["note", "new"],
  summary: "Make a note, and print its id",
  args: "[title...]",
  details:
    "Kept with the workspace's notes. --show opens it in front of the user. Write into it\n" +
    "with nexus note write, put files in with nexus note add.",
  flags: {
    show: { type: "boolean", description: "Open it in front of the user" },
    workspace: WORKSPACE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const title = positionals.join(" ").trim();
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    await mayChange(ctx, workspace, { kind: "noteNew", detail: title || "untitled" });
    const note = await ctx.services.notes.create(workspace.id, title);
    if (flags.show === true) {
      await ctx.services.ui("note.show", { workspaceId: workspace.id, noteId: note.id, title });
    }
    const shown = flags.show === true ? " and opened it" : "";
    return output(`Made the note ${named(note)}${shown}.`, {
      id: note.id,
      title: note.title,
      workspaceId: workspace.id,
    });
  },
};

export const noteShow: CliCommand = {
  path: ["note", "show"],
  summary: "Open a note in front of the user",
  args: "<note>",
  details: `${NOTE_ARG_HELP}\nIts workspace is shown, and its tab in front.`,
  flags: { workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "note");
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const note = await findNote(ctx, workspace.id, selector as string);
    await mayChange(ctx, workspace, { kind: "open", detail: note.title || note.id });
    await ctx.services.ui("note.show", {
      workspaceId: workspace.id,
      noteId: note.id,
      ...(note.title ? { title: note.title } : {}),
    });
    return output(`Opened the note ${named(note)}.`, { id: note.id, workspaceId: workspace.id });
  },
};
