import path from "node:path";
import type { CliRecorder } from "../../../../shared/cli/ui";
import { imagesOf, markdownToBlocks } from "../../../../shared/notes/from-markdown";
import { insertionIndex } from "../../../../shared/notes/insert";
import type { DocNode } from "../../../../shared/notes/markdown";
import type { ParticipantCount } from "../../../../shared/notes/transcript";
import { clockOf } from "../../../../shared/notes/transcript-edits";
import type { NoteAsset, NoteContent } from "../../../../shared/notes/types";
import { CliUsageError, type ParsedArgs } from "../args";
import { type CliContext, CliError, mayChange, resolveWorkspace } from "../context";
import { callerPath } from "../paths";

import { type CliCommand, output } from "../registry";
import { WORKSPACE_FLAG } from "./flags";

import { findNote, NOTE_ARG_HELP, named } from "./note-read";

const UNDER_FLAG = {
  type: "string",
  value: "HEADING",
  description: "At the end of the part under this heading (its text), not of the note",
} as const;

function underFlag(flags: ParsedArgs["flags"], note: NoteContent): string | undefined {
  const under = flags.under as string | undefined;
  if (under === undefined) return undefined;
  if (under.trim() === "") throw new CliUsageError("--under takes a heading's text");
  if (insertionIndex(note.doc, under) === null) {
    throw new CliError(`${named(note)} has no heading "${under.trim()}"`);
  }
  return under;
}

function decoded(src: string): string {
  try {
    return decodeURI(src);
  } catch {
    return src;
  }
}

async function putFile(
  ctx: CliContext,
  workspaceId: string,
  note: NoteContent,
  file: string,
): Promise<{ asset: NoteAsset; block: DocNode }> {
  const where = callerPath(ctx, file);
  const data = await ctx.services.readFile(ctx.caller.workspaceId, where);
  if (data === null) throw new CliError(`no file ${where}`);
  return ctx.services.notes.addAsset(
    workspaceId,
    note.id,
    Buffer.from(data, "base64"),
    path.basename(where),
  );
}

export const noteWrite: CliCommand = {
  path: ["note", "write"],
  summary: "Add Markdown to a note: at its end, or under one of its headings",
  args: "<note> <text...>",
  details:
    `${NOTE_ARG_HELP}\n` +
    'The text is Markdown ("-" reads it from standard input): headings, lists, to-dos\n' +
    "(- [ ]), quotes, code, links. An image (![what](chart.png)) is a file of this\n" +
    "computer, put into the note and shown there; one on the web is linked. What is in the\n" +
    "note stays: the text goes at its end, or with --under at the end of that heading's part.\n" +
    "A note open in the app gets it too, where the user sees it.",
  flags: { under: UNDER_FLAG, workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, ...words] = positionals;
    if (selector === undefined) throw new CliUsageError("missing <note>");
    const fromStdin = words.length === 1 && words[0] === "-";
    const text = fromStdin ? (ctx.invocation.stdin ?? "") : words.join(" ");
    const blocks = markdownToBlocks(text);
    if (blocks.length === 0) throw new CliUsageError("nothing to write");
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const note = await findNote(ctx, workspace.id, selector);
    const under = underFlag(flags, note);
    await mayChange(ctx, workspace, {
      kind: "noteWrite",
      detail: note.title || note.id,
      body: text.trim(),
    });
    for (const image of imagesOf(blocks)) {
      const src = String(image.attrs?.src ?? "");
      if (/^(https?:|data:)/i.test(src) || src === "") {
        const alt = String(image.attrs?.alt ?? "");
        image.type = "paragraph";
        image.content = src.startsWith("http")
          ? [{ type: "text", text: alt || src, marks: [{ type: "link", attrs: { href: src } }] }]
          : alt
            ? [{ type: "text", text: alt }]
            : [];
        delete image.attrs;
        continue;
      }
      const { asset } = await putFile(ctx, workspace.id, note, decoded(src));
      image.attrs = { src: asset.src, alt: String(image.attrs?.alt ?? "") || asset.name };
    }
    await ctx.services.notes.append(workspace.id, note.id, blocks, under);
    const where = under ? ` under "${under.trim()}"` : "";
    return output(`Wrote into the note ${named(note)}${where}.`, {
      id: note.id,
      workspaceId: workspace.id,
      blocks: blocks.length,
      ...(under ? { under } : {}),
    });
  },
};

export const noteAdd: CliCommand = {
  path: ["note", "add"],
  summary: "Put files into a note: images shown, other files as attachments",
  args: "<note> <file...>",
  details:
    `${NOTE_ARG_HELP}\n` +
    "Files of this computer (this terminal's), copied into the note's folder: an image\n" +
    "(png, jpg, gif, webp) into screens/ and shown, anything else into materials/. They\n" +
    "go at the note's end, or with --under at the end of that heading's part.",
  flags: { under: UNDER_FLAG, workspace: WORKSPACE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector, ...files] = positionals;
    if (selector === undefined) throw new CliUsageError("missing <note>");
    if (files.length === 0) throw new CliUsageError("missing <file>");
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const note = await findNote(ctx, workspace.id, selector);
    const under = underFlag(flags, note);
    await mayChange(ctx, workspace, {
      kind: "noteWrite",
      detail: note.title || note.id,
      body: files.map((f) => path.basename(f)).join("\n"),
    });
    const put = [];
    for (const file of files) put.push(await putFile(ctx, workspace.id, note, file));
    await ctx.services.notes.append(
      workspace.id,
      note.id,
      put.map((p) => p.block),
      under,
    );
    const assets = put.map((p) => p.asset);
    return output(
      `Put into the note ${named(note)}:\n${assets.map((a) => `  ${a.src}`).join("\n")}`,
      { id: note.id, workspaceId: workspace.id, assets },
    );
  },
};

async function recorderText(ctx: CliContext, recorder: CliRecorder): Promise<string> {
  if (recorder.phase === "idle" || !recorder.workspaceId || !recorder.noteId) {
    const can =
      recorder.voice === "signed-out"
        ? "Recording needs a NexusCode sign-in (Settings › Remote)."
        : recorder.voice === "unavailable"
          ? "The NexusCode server signed in to has no voice recognition."
          : `A recording can start: nexus note record <note>.${process.platform === "darwin" ? " macOS asks for the microphone the first time." : ""}`;
    return `Nothing records now. ${can}`;
  }
  const { workspaceId, noteId } = recorder;
  const note = await ctx.services.notes
    .read(workspaceId, noteId)
    .catch(() => ({ id: noteId, title: "" }));
  const at = clockOf(recorder.elapsedMs ?? 0);
  return recorder.phase === "paused"
    ? `The recording of ${named(note)} is paused at ${at}.`
    : `Recording into ${named(note)}: ${at} (${recorder.phase}).`;
}

export const noteRecord: CliCommand = {
  path: ["note", "record"],
  summary: "Record into a note, or pause, go on or stop; with neither, tell what records",
  args: "[note]",
  details:
    `${NOTE_ARG_HELP}\n` +
    "Records what is said into the note, as its record button does, the note opened in front\n" +
    "of the user; nexus note read prints what was said so far. It takes the microphone: the\n" +
    "user allows it each time. One note records at a time. It needs a NexusCode sign-in on a\n" +
    "server with voice recognition; with no note, nexus note record says whether it can.",
  flags: {
    pause: { type: "boolean", description: "Pause the recording" },
    resume: { type: "boolean", description: "Go on with the paused recording" },
    stop: { type: "boolean", description: "Stop the recording" },
    participants: {
      type: "string",
      value: "N|auto",
      description: "The expected participant count when starting",
    },
    workspace: WORKSPACE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    if (positionals.length > 1) throw new CliUsageError("too many arguments");
    const [selector] = positionals;
    const acts = (["pause", "resume", "stop"] as const).filter((a) => flags[a] === true);
    if (acts.length > 1) throw new CliUsageError("--pause, --resume or --stop: one of them");
    const [act] = acts;
    const count = flags.participants as string | undefined;
    let participants: ParticipantCount | undefined;
    if (count !== undefined) {
      if (!selector || act)
        throw new CliUsageError("--participants goes with a note when starting");
      if (count === "auto") participants = count;
      else if (/^[1-9]\d*$/.test(count) && Number.isSafeInteger(Number(count)))
        participants = Number(count);
      else throw new CliUsageError("--participants takes a positive whole number or auto");
    }
    if (act && selector !== undefined) {
      throw new CliUsageError(`--${act} goes to the recording there is; leave out <note>`);
    }
    if (selector === undefined && !act) {
      const recorder = await ctx.services.ui("note.recorder", { action: "status" });
      return output(await recorderText(ctx, recorder), recorder);
    }
    if (act) {
      const now = await ctx.services.ui("note.recorder", { action: "status" });
      if (!now.workspaceId || !now.noteId) throw new CliError("nothing records now");
      const workspace = resolveWorkspace(ctx, now.workspaceId);
      const note = await ctx.services.notes
        .read(now.workspaceId, now.noteId)
        .catch(() => ({ id: now.noteId as string, title: "" }));
      const change = { detail: note.title || note.id };
      if (act === "resume") {
        await ctx.services.askUser(
          {
            fromWorkspaceId: ctx.caller.workspaceId,
            fromTabId: ctx.caller.tabId,
            toWorkspaceId: workspace.id,
            change: { kind: "noteRecord", ...change, eachTime: true },
          },
          ctx.signal,
        );
      } else {
        await mayChange(ctx, workspace, { kind: "noteRecordStop", ...change });
      }
      const recorder = await ctx.services.ui("note.recorder", { action: act });
      return output(await recorderText(ctx, recorder), recorder);
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const note = await findNote(ctx, workspace.id, selector as string);
    await ctx.services.askUser(
      {
        fromWorkspaceId: ctx.caller.workspaceId,
        fromTabId: ctx.caller.tabId,
        toWorkspaceId: workspace.id,
        change: {
          kind: "noteRecord",
          eachTime: true,
          detail: note.title || note.id,
          ...(participants !== undefined ? { body: `Participants: ${participants}` } : {}),
        },
      },
      ctx.signal,
    );
    const recorder = await ctx.services.ui(
      "note.recorder",
      {
        action: "start",
        workspaceId: workspace.id,
        noteId: note.id,
        ...(participants !== undefined ? { participants } : {}),
      },
      RECORD_START_MS,
    );
    return output(await recorderText(ctx, recorder), recorder);
  },
};

const RECORD_START_MS = 90_000;

export const RECORDING_FLAG = {
  type: "string",
  value: "ID",
  description: "Recording id or prefix. Required when the note has multiple recordings",
} as const;
