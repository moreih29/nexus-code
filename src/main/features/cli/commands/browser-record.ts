import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  RECORD_DEFAULT_SECONDS,
  RECORD_MAX_SECONDS,
  type RecordEnding,
} from "../../../../shared/browser/recording";
import { formatBytes } from "../../../../shared/util/format-bytes";
import { shortId } from "../../../../shared/util/short-id";
import { RecordingRefused, type RecordingResult } from "../../browser/recordings";
import { CliUsageError, exactArgs, parseDuration } from "../args";
import { type CliContext, CliError } from "../context";
import { callerPath, onAppMachine } from "../paths";
import { type CliCommand, output } from "../registry";
import { PAGE_FLAGS, pageOf } from "./browser-control-actions";

const ENDED: Record<RecordEnding, string> = {
  stopped: "",
  time: " It ended by itself at its time limit.",
  closed: " It ended when the tab closed.",
  failed: " It ended early: the recording failed, and the file may be cut short.",
};

function recordingsOf(ctx: CliContext): NonNullable<CliContext["services"]["recordings"]> {
  const recordings = ctx.services.recordings;
  if (!recordings) throw new CliError("browser tabs cannot be recorded here");
  return recordings;
}

function videoPath(ctx: CliContext, tabId: string, out: string | undefined): string {
  if (!onAppMachine(ctx)) {
    return path.join(
      os.tmpdir(),
      `nexus-browser-${shortId(tabId)}-${ctx.services.clock.now()}.webm`,
    );
  }
  if (out !== undefined) return callerPath(ctx, out);
  return callerPath(
    ctx,
    `nexus-browser-${shortId(tabId)}-${ctx.services.clock.now()}.webm`,
    ctx.invocation.tempDir,
  );
}

const browserRecordStart: CliCommand = {
  path: ["browser", "record", "start"],
  summary: "Start recording a browser tab's page, with its sound, as a video",
  details:
    "Records what the page draws and the sound it plays into a WebM file, until nexus browser\n" +
    `record stop, the tab closes, or --max passes (${RECORD_DEFAULT_SECONDS}s unless given, ${RECORD_MAX_SECONDS / 60}m at most). Saved where\n` +
    "--out says, from this directory, or in the temp directory. A headless tab records as it\n" +
    "is; a tab in the tab bar has to be shown, and records nothing new while it is hidden.\n" +
    "Stopping also saves a PNG of frames taken through the recording, each with its time, to\n" +
    "look at in place of the video. One recording a tab at a time.",
  flags: {
    out: { type: "string", value: "FILE", description: "Save the video as FILE (.webm)" },
    max: { type: "string", value: "DURATION", description: "End by itself after this long" },
    "no-audio": { type: "boolean", description: "Record the picture only" },
    ...PAGE_FLAGS,
  },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const maxMs =
      flags.max === undefined
        ? RECORD_DEFAULT_SECONDS * 1000
        : parseDuration(flags.max as string, "max");
    if (maxMs < 1000 || maxMs > RECORD_MAX_SECONDS * 1000) {
      throw new CliUsageError(`--max takes 1s to ${RECORD_MAX_SECONDS / 60}m`);
    }
    if (flags.out !== undefined && !onAppMachine(ctx)) {
      throw new CliUsageError(
        "--out works on the computer the app runs on; from here the video is saved there",
      );
    }
    const recordings = recordingsOf(ctx);
    const { workspace, tab } = await pageOf(ctx, flags, false);
    const file = videoPath(ctx, tab.id, flags.out as string | undefined);
    const audio = flags["no-audio"] !== true;
    let recordingId: string;
    try {
      recordingId = recordings.begin(tab.id, file, audio);
    } catch (error) {
      if (error instanceof RecordingRefused) throw new CliError(error.message);
      throw error;
    }
    try {
      await ctx.services.ui("browser.record.start", {
        workspaceId: workspace.id,
        tabId: tab.id,
        recordingId,
        audio,
        maxSeconds: maxMs / 1000,
      });
    } catch (error) {
      await recordings.cancel(recordingId);
      throw error;
    }
    return output(
      `Recording ${tab.title} (${shortId(tab.id)}) to ${file}, for ${maxMs / 1000}s at most. "nexus browser record stop" ends it.`,
      { tabId: tab.id, workspaceId: workspace.id, path: file, audio, maxSeconds: maxMs / 1000 },
    );
  },
};

function saved(ctx: CliContext, result: RecordingResult) {
  const local = onAppMachine(ctx);
  const sound = result.audio ? "with sound" : "no sound";
  const lines = [
    `Saved ${result.file}${local ? "" : " on the computer the app runs on"} (${result.seconds.toFixed(1)}s, ${formatBytes(result.bytes)}, ${sound}).${ENDED[result.ended]}`,
  ];
  let frames = result.frames;
  const files: { path: string; base64: string }[] = [];
  if (frames !== null && !local) {
    const here = callerPath(ctx, path.basename(frames), ctx.invocation.tempDir);
    files.push({ path: here, base64: fs.readFileSync(frames).toString("base64") });
    frames = here;
  }
  if (frames !== null) lines.push(`Frames: ${frames}`);
  return { text: lines.join("\n"), frames, files };
}

const browserRecordStop: CliCommand = {
  path: ["browser", "record", "stop"],
  summary: "End a browser tab's recording and print where it was saved",
  details:
    "Prints the video file and the PNG of its frames. A recording that ended by itself, at\n" +
    "its time limit or when its tab closed, is reported here once.",
  flags: PAGE_FLAGS,
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const recordings = recordingsOf(ctx);
    const { workspace, tab } = await pageOf(ctx, flags, false);
    const recordingId = recordings.recording(tab.id);
    if (recordingId !== null) {
      try {
        await ctx.services.ui("browser.record.stop", { workspaceId: workspace.id, recordingId });
      } finally {
        await recordings.finish(recordingId, 0, "failed");
      }
    }
    const result = recordings.takeResult(tab.id);
    if (!result) {
      throw new CliError(
        `${shortId(tab.id)} is not being recorded; "nexus browser record start" starts one`,
      );
    }
    const { text, frames, files } = saved(ctx, result);
    return output(
      text,
      {
        tabId: tab.id,
        workspaceId: workspace.id,
        path: result.file,
        frames,
        seconds: result.seconds,
        bytes: result.bytes,
        audio: result.audio,
        ended: result.ended,
      },
      files.length > 0 ? { files } : {},
    );
  },
};

export const browserRecordCommands: CliCommand[] = [browserRecordStart, browserRecordStop];
