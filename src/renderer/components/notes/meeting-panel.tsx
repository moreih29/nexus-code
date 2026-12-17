import { ArrowUp, MessageCircle, Pause, Play, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TranscriptRecording } from "../../../shared/notes/transcript";
import { clockOf } from "../../../shared/notes/transcript-edits";
import { NoteAssetUrls, notesApi } from "../../services/notes/api";
import { flushTranscript } from "../../services/notes/transcripts";
import { Button } from "../ui/button";

export function takeAt(recording: TranscriptRecording, at: number) {
  if (recording.audioRemoved) return;
  return recording.takes.findLast((t) => t.offsetMs <= at);
}

export function useRecordingSizes(
  workspaceId: string,
  noteId: string,
  recordings: readonly TranscriptRecording[],
  liveId: string | null,
  readOnly: boolean,
) {
  const files = readOnly
    ? ""
    : recordings
        .flatMap((r) => (r.id === liveId || r.audioRemoved ? [] : r.takes.map((t) => t.file)))
        .join("|");
  const [sizes, setSizes] = useState<Record<string, number>>({});
  useEffect(() => {
    let live = true;
    const paths = files ? files.split("|") : [];
    setSizes({});
    if (paths.length)
      void Promise.all(
        Array.from({ length: Math.ceil(paths.length / 500) }, (_, i) =>
          notesApi.recordingSizes(workspaceId, noteId, paths.slice(i * 500, i * 500 + 500)),
        ),
      )
        .then((chunks) => {
          if (!live) return;
          const values = chunks.flat();
          setSizes(Object.fromEntries(paths.map((path, i) => [path, values[i] ?? 0])));
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [workspaceId, noteId, files]);
  return sizes;
}
export interface Clip {
  file: string;
  start: number;
  end: number;
  offset: number;
}

export function EvidencePlayer({
  workspaceId,
  noteId,
  clip,
  close,
}: {
  workspaceId: string;
  noteId: string;
  clip: Clip;
  close: () => void;
}) {
  const { t } = useTranslation("notes");
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [error, setError] = useState(false);
  const [position, setPosition] = useState(clip.start);
  useEffect(() => {
    const player = audio.current;
    if (!player) return;
    let live = true;
    const urls = new NoteAssetUrls(workspaceId, noteId);
    setError(false);
    const fail = () => {
      if (live) setError(true);
    };
    player.onerror = fail;
    void urls.get(clip.file).then((url) => {
      if (live) player.src = url;
    }, fail);
    return () => {
      live = false;
      player.onerror = null;
      player.pause();
      player.removeAttribute("src");
      player.load();
      urls.dispose();
    };
  }, [workspaceId, noteId, clip.file]);
  useEffect(() => {
    const player = audio.current;
    if (!player) return;
    let live = true;
    const start = () => {
      if (!live) return;
      setPosition(clip.start);
      player.currentTime = (clip.start - clip.offset) / 1000;
      void player.play().catch(() => {
        if (live) setPlaying(false);
      });
    };
    if (player.readyState >= 1) start();
    else player.onloadedmetadata = start;
    return () => {
      live = false;
      player.onloadedmetadata = null;
      player.pause();
    };
  }, [clip]);
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-2 text-app-micro">
      <audio
        ref={audio}
        onPlaying={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => {
          const player = e.currentTarget;
          const at = player.currentTime * 1000 + clip.offset;
          if (at >= clip.end) player.pause();
          setPosition(Math.min(at, clip.end));
        }}
      >
        <track kind="captions" />
      </audio>
      {error ? (
        <span className="flex-1">{t("meeting.unavailable")}</span>
      ) : (
        <>
          <Button
            size="icon-sm"
            aria-label={t(playing ? "recorder.pause" : "meeting.play")}
            onClick={() => {
              const player = audio.current;
              if (!player) return;
              if (!player.paused) return player.pause();
              if (position >= clip.end || player.ended)
                player.currentTime = (clip.start - clip.offset) / 1000;
              void player.play().catch(() => setError(true));
            }}
          >
            {playing ? <Pause /> : <Play />}
          </Button>
          <span className="tabular-nums">{clockOf(position)}</span>
          <input
            className="min-w-0 flex-1"
            aria-label={t("meeting.seek")}
            type="range"
            min={clip.start}
            max={clip.end}
            step={100}
            value={position}
            onChange={(e) => {
              if (audio.current)
                audio.current.currentTime = (Number(e.target.value) - clip.offset) / 1000;
            }}
          />
          <button
            type="button"
            onClick={() => {
              const next = rate >= 2 ? 1 : rate + 0.25;
              setRate(next);
              if (audio.current) audio.current.playbackRate = next;
            }}
          >
            {rate}×
          </button>
        </>
      )}
      <button type="button" aria-label={t("common:action.close")} onClick={close}>
        <X className="size-4" />
      </button>
    </div>
  );
}

export function MeetingQuestions({
  recordings,
  workspaceId,
  noteId,
  flush,
  reveal,
}: {
  recordings: readonly TranscriptRecording[];
  workspaceId: string;
  noteId: string;
  flush: () => Promise<boolean>;
  reveal: (id: string, at: number) => void;
}) {
  const { t, i18n } = useTranslation("notes");
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const chosen = recordings.find((r) => r.id === selected) ?? recordings.at(-1);
  const [input, setInput] = useState("");
  const [memo, setMemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    id: string;
    question: string;
    answer: string;
    sources: number[];
    failed?: boolean;
  }>();
  if (!chosen) return null;
  const ask = async () => {
    const question = input.trim();
    if (!question || busy) return;
    setBusy(true);
    setResult(undefined);
    try {
      if (!(await flush())) throw Error();
      await flushTranscript(workspaceId, noteId, false, true);
      const reply = await notesApi.askMeeting(workspaceId, noteId, chosen.id, question, memo);
      setResult({
        id: chosen.id,
        question,
        ...("error" in reply
          ? { answer: t(`meeting.failure.${reply.error.kind}`), sources: [], failed: true }
          : reply),
      });
      if (!("error" in reply)) setInput("");
    } catch {
      setResult({
        id: chosen.id,
        question,
        answer: t("meeting.failure.failed"),
        sources: [],
        failed: true,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="max-h-[65%] shrink-0 overflow-auto border-b border-border px-3 py-1.5 text-app-ui-sm">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 text-[var(--state-info-fg)]"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <MessageCircle className="size-4" />
        {t("meeting.ask")}
        {open && <X className="ml-auto size-4" />}
      </button>
      {chosen.highlights?.length ? (
        <div className="mt-1 flex items-center gap-2 overflow-auto text-app-micro text-[var(--state-warning-fg)]">
          <span className="shrink-0">{t("meeting.time")}</span>
          {Array.from(new Set(chosen.highlights)).map((at) => (
            <button
              key={at}
              type="button"
              onClick={() => {
                setOpen(false);
                reveal(chosen.id, at);
              }}
            >
              {clockOf(at)}
            </button>
          ))}
        </div>
      ) : null}
      {open && (
        <form
          className="mt-2 flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void ask();
          }}
        >
          {recordings.length > 1 && (
            <select
              aria-label={t("meeting.recording")}
              className="bg-background"
              disabled={busy}
              value={chosen.id}
              onChange={(e) => {
                setSelected(e.target.value);
                setResult(undefined);
              }}
            >
              {recordings.map((r) => (
                <option key={r.id} value={r.id}>
                  {new Date(r.startedAt).toLocaleString(i18n.language)}
                </option>
              ))}
            </select>
          )}
          {result?.id === chosen.id && (
            <div className="rounded-(--radius-control) bg-muted/50 p-2 break-words">
              <b>{result.question}</b>
              <p className="my-1 whitespace-pre-wrap">{result.answer}</p>
              {!result.failed && !result.sources.length && (
                <p className="text-app-micro text-muted-foreground">{t("meeting.noSource")}</p>
              )}
              {result.sources.map((at) => (
                <button
                  type="button"
                  key={at}
                  className="mr-2 text-[var(--state-info-fg)]"
                  onClick={() => {
                    setOpen(false);
                    reveal(chosen.id, at);
                  }}
                >
                  {clockOf(at)}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-1">
            <input
              value={input}
              maxLength={2000}
              disabled={busy}
              onChange={(e) => setInput(e.target.value)}
              aria-label={t("meeting.ask")}
              placeholder={t("meeting.question")}
              className="min-w-0 flex-1 rounded-(--radius-control) border border-border bg-background px-2"
            />
            <Button
              size="icon-sm"
              type="submit"
              disabled={busy || !input.trim()}
              aria-label={t("agent.send")}
            >
              <ArrowUp />
            </Button>
          </div>
          {busy && (
            <span className="text-app-micro text-muted-foreground">{t("meeting.answering")}</span>
          )}
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={memo}
              disabled={busy}
              onChange={(e) => setMemo(e.target.checked)}
            />
            {t("meeting.memo")}
          </label>
        </form>
      )}
    </div>
  );
}
