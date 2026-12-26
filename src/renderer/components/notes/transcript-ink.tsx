import { useLayoutEffect, useRef } from "react";
import { dryInk, type Ink, joinInk, NO_INK, restInk } from "../../services/voice/live-ink";
import { SPLIT_UPDATE_MS, VoiceInk } from "../voice/voice-ink";

const HANDED_OVER_MS = 1000;

interface Left {
  ink: Ink;
  at: number;
}

export class InkTrail {
  private line: Left | null = null;
  private partial: Left | null = null;
  private cut: Left | null = null;

  leavePartial(ink: Ink, now = Date.now()): void {
    this.partial = { ink, at: now };
    this.cut = this.partial;
  }

  leaveLine(ink: Ink, now = Date.now()): void {
    this.line = { ink, at: now };
  }

  restFor(text: string, now = Date.now()): Ink {
    const cut = this.cut && now - this.cut.at <= SPLIT_UPDATE_MS ? this.cut.ink : NO_INK;
    return restInk(cut, text, now);
  }

  takeFor(own: Ink | null, now = Date.now()): Ink | null {
    const recent = (left: Left | null) =>
      left && now - left.at <= HANDED_OVER_MS ? left.ink : null;
    const line = own ?? recent(this.line);
    const partial = recent(this.partial);
    this.partial = null;
    return line || partial ? joinInk(line, partial) : null;
  }
}

export function PartialInk({ text, trail }: { text: string; trail: InkTrail }) {
  const latest = useRef<Ink | null>(null);
  useLayoutEffect(
    () => () => {
      if (latest.current) trail.leavePartial(latest.current);
    },
    [trail],
  );
  return (
    <VoiceInk
      text={text}
      range={{ from: 0, sharp: 0, to: text.length }}
      start={() => trail.restFor(text)}
      onInk={(ink) => {
        latest.current = ink;
      }}
    />
  );
}

export function LineInk({
  text,
  newest,
  trail,
}: {
  text: string;
  newest: boolean;
  trail: InkTrail;
}) {
  return (
    <VoiceInk
      text={text}
      range={{ from: 0, sharp: text.length, to: text.length }}
      start={() => dryInk(text)}
      before={newest ? (own) => trail.takeFor(own) : undefined}
      onInk={newest ? (ink) => trail.leaveLine(ink) : undefined}
    />
  );
}
