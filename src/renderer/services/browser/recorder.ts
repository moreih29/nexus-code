import { ipcCallResult, unwrapIpcResult } from "@/ipc/client";
import {
  frameLabel,
  RECORD_FRAME_EVERY_MS,
  RECORD_FRAME_LIMIT,
  RECORD_FRAME_WIDTH,
  RECORD_LABEL_HEIGHT,
  type RecordEnding,
  type RecordedFrame,
  sheetLayout,
  thinFrames,
} from "../../../shared/browser/recording";

const VIDEO_TYPES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
const VIDEO_BITS_PER_SECOND = 1_500_000;
const AUDIO_BITS_PER_SECOND = 64_000;
const SLICE_MS = 1000;
const MAX_WIDTH = 1280;
const MAX_HEIGHT = 800;
const START_WAIT_MS = 8000;
const FIRST_FRAME_WAIT_MS = 1500;

function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

interface Live {
  readonly stream: MediaStream;
  readonly media: MediaRecorder;
  readonly video: HTMLVideoElement;
  readonly since: number;
  readonly stopped: Promise<void>;
  writes: Promise<void>;
  frames: RecordedFrame<HTMLCanvasElement>[];
  frameEveryMs: number;
  frameTimer: ReturnType<typeof setTimeout> | undefined;
  endTimer: ReturnType<typeof setTimeout> | undefined;
  ending: Promise<void> | null;
}

const live = new Map<string, Live>();

function takeFrame(recording: Live): void {
  const { video } = recording;
  if (video.videoWidth === 0 || video.videoHeight === 0) return;
  const canvas = document.createElement("canvas");
  canvas.width = RECORD_FRAME_WIDTH;
  canvas.height = Math.round((RECORD_FRAME_WIDTH * video.videoHeight) / video.videoWidth);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  recording.frames.push({ atMs: performance.now() - recording.since, picture: canvas });
  if (recording.frames.length > RECORD_FRAME_LIMIT) {
    recording.frames = thinFrames(recording.frames);
    recording.frameEveryMs *= 2;
  }
}

function keepTakingFrames(recording: Live): void {
  recording.frameTimer = setTimeout(() => {
    takeFrame(recording);
    keepTakingFrames(recording);
  }, recording.frameEveryMs);
}

async function frameSheet(
  frames: readonly RecordedFrame<HTMLCanvasElement>[],
): Promise<Uint8Array | undefined> {
  const first = frames[0];
  if (!first) return undefined;
  const { width, height } = first.picture;
  const layout = sheetLayout(frames.length, width, height);
  const sheet = document.createElement("canvas");
  sheet.width = layout.width;
  sheet.height = layout.height;
  const pen = sheet.getContext("2d");
  if (!pen) return undefined;
  pen.fillStyle = "#111";
  pen.fillRect(0, 0, sheet.width, sheet.height);
  pen.font = "14px sans-serif";
  pen.textBaseline = "middle";
  frames.forEach((frame, index) => {
    const cell = layout.cells[index];
    if (!cell) return;
    pen.drawImage(frame.picture, cell.x, cell.y, width, height);
    pen.fillStyle = "#fff";
    pen.fillText(frameLabel(frame.atMs), cell.x + 6, cell.y + height + RECORD_LABEL_HEIGHT / 2);
  });
  const blob = await new Promise<Blob | null>((resolve) => sheet.toBlob(resolve, "image/png"));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : undefined;
}

function end(recordingId: string, ended: RecordEnding): Promise<void> {
  const recording = live.get(recordingId);
  if (!recording) return Promise.resolve();
  recording.ending ??= (async () => {
    clearTimeout(recording.frameTimer);
    clearTimeout(recording.endTimer);
    const last = recording.frames.at(-1);
    const sinceLast = performance.now() - recording.since - (last?.atMs ?? 0);
    if (!last || sinceLast >= recording.frameEveryMs / 2) takeFrame(recording);
    const seconds = (performance.now() - recording.since) / 1000;
    if (recording.media.state !== "inactive") recording.media.stop();
    await recording.stopped;
    await recording.writes;
    for (const track of recording.stream.getTracks()) track.stop();
    recording.video.srcObject = null;
    const frames = await frameSheet(recording.frames).catch(() => undefined);
    live.delete(recordingId);
    await ipcCallResult("browser", "recordFinish", {
      recordingId,
      seconds,
      ended,
      ...(frames ? { frames } : {}),
    });
  })();
  return recording.ending;
}

export async function startBrowserRecording(
  recordingId: string,
  audio: boolean,
  maxSeconds: number,
): Promise<void> {
  const asked = navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { max: 15 }, width: { max: MAX_WIDTH }, height: { max: MAX_HEIGHT } },
    audio,
  });
  const stream = await within(asked, START_WAIT_MS);
  if (!stream) {
    void asked.then(
      (late) => {
        for (const track of late.getTracks()) track.stop();
      },
      () => {},
    );
    throw new Error("the page gave no picture to record");
  }
  const [track] = stream.getVideoTracks();
  const mimeType = VIDEO_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
  const media = new MediaRecorder(stream, {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
    audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
  });
  const video = document.createElement("video");
  video.muted = true;
  video.srcObject = stream;
  await within(video.play(), FIRST_FRAME_WAIT_MS).catch(() => {});
  let stopped: () => void = () => {};
  const recording: Live = {
    stream,
    media,
    video,
    since: performance.now(),
    stopped: new Promise<void>((resolve) => {
      stopped = resolve;
    }),
    writes: Promise.resolve(),
    frames: [],
    frameEveryMs: RECORD_FRAME_EVERY_MS,
    frameTimer: undefined,
    endTimer: undefined,
    ending: null,
  };
  media.ondataavailable = (event) => {
    if (!event.data.size) return;
    const piece = event.data;
    recording.writes = recording.writes.then(async () => {
      unwrapIpcResult(
        await ipcCallResult("browser", "recordChunk", {
          recordingId,
          bytes: new Uint8Array(await piece.arrayBuffer()),
        }),
      );
    });
    recording.writes = recording.writes.catch((error: unknown) => {
      console.warn("[browser] recording not written", error);
      void end(recordingId, "failed");
    });
  };
  media.onstop = () => stopped();
  media.onerror = () => {
    stopped();
    void end(recordingId, "failed");
  };
  track?.addEventListener("ended", () => void end(recordingId, "closed"));
  live.set(recordingId, recording);
  media.start(SLICE_MS);
  takeFrame(recording);
  keepTakingFrames(recording);
  recording.endTimer = setTimeout(() => void end(recordingId, "time"), maxSeconds * 1000);
}

export function stopBrowserRecording(recordingId: string): Promise<void> {
  return end(recordingId, "stopped");
}
