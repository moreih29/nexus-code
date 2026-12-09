import { useCallback, useRef, useState } from "react";

export type ChangedStateOffer<T> = (next: T | ((was: T) => T)) => void;

export function useChangedState<T extends object | string | number | boolean | null | undefined>(
  initial: T | (() => T),
  same: (was: T, next: T) => boolean,
): [T, ChangedStateOffer<T>] {
  const [value, setValue] = useState(initial);
  const latest = useRef(value);
  latest.current = value;
  const sameRef = useRef(same);
  sameRef.current = same;
  const offer = useCallback<ChangedStateOffer<T>>((next) => {
    const was = latest.current;
    const now = typeof next === "function" ? (next as (was: T) => T)(was) : next;
    if (now === was || sameRef.current(was, now)) return;
    latest.current = now;
    setValue(() => now);
  }, []);
  return [value, offer];
}
