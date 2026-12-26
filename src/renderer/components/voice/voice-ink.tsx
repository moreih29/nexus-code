import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type Ink,
  inkDry,
  inkSpans,
  type LiveRange,
  NO_INK,
  writeInk,
} from "../../services/voice/live-ink";

const FRAME_MS = 30;
export const SPLIT_UPDATE_MS = 150;

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function VoiceInk({
  text,
  range: { from, sharp, to },
  start,
  before,
  onInk,
}: {
  text: string;
  range: LiveRange;
  start?: () => Ink;
  before?: (own: Ink | null) => Ink | null;
  onInk?: (ink: Ink) => void;
}) {
  const [ink, setInk] = useState(
    () => start?.() ?? writeInk(NO_INK, text, { from, sharp, to }, Date.now()),
  );
  const [now, setNow] = useState(() => Date.now());
  const drawn = useRef<Ink | null>(null);
  const cut = useRef<{ ink: Ink; at: number } | null>(null);
  const hooks = useRef({ before, onInk });
  hooks.current = { before, onInk };
  const first = useRef(ink);
  useLayoutEffect(() => {
    const at = Date.now();
    const last = drawn.current;
    const own = cut.current && at - cut.current.at <= SPLIT_UPDATE_MS ? cut.current.ink : last;
    cut.current = last && text.length < last.text.length ? { ink: last, at } : null;
    const next = writeInk(
      hooks.current.before?.(own) ?? own ?? first.current,
      text,
      { from, sharp, to },
      at,
    );
    drawn.current = next;
    hooks.current.onInk?.(next);
    setInk(next);
    setNow(at);
  }, [text, from, sharp, to]);
  useEffect(() => {
    if (reducedMotion()) {
      setNow(Number.MAX_SAFE_INTEGER);
      return;
    }
    let last = 0;
    let frame = requestAnimationFrame(function step() {
      const at = Date.now();
      const dry = inkDry(ink, at);
      if (dry || at - last >= FRAME_MS) {
        last = at;
        setNow(at);
      }
      if (!dry) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [ink]);
  return inkSpans(ink, now).map((span) => (
    <span key={span.start} style={span.alpha < 1 ? { opacity: span.alpha } : undefined}>
      {span.text}
    </span>
  ));
}
