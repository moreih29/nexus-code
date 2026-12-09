import { expect, test } from "bun:test";
import * as React from "react";
import { useChangedState } from "../../../../src/renderer/hooks/use-changed-state";

function mount<T>(hook: () => T) {
  const values: unknown[] = [];
  const sets: unknown[] = [];
  let index = 0;
  const dispatcher = {
    useState(initial: unknown) {
      const slot = index++;
      if (!(slot in values)) values[slot] = typeof initial === "function" ? initial() : initial;
      return [
        values[slot],
        (next: unknown) => {
          sets.push(next);
          values[slot] = typeof next === "function" ? next(values[slot]) : next;
        },
      ];
    },
    useRef(initial: unknown) {
      const slot = index++;
      values[slot] ??= { current: initial };
      return values[slot];
    },
    useCallback: (callback: unknown) => {
      const slot = index++;
      values[slot] ??= callback;
      return values[slot];
    },
  };
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: {
        H: typeof dispatcher | null;
      };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const render = (): T => {
    index = 0;
    const previous = internals.H;
    internals.H = dispatcher;
    try {
      return hook();
    } finally {
      internals.H = previous;
    }
  };
  return { render, sets };
}

const sameList = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

test("an unchanged value leaves the state alone, so nothing waits in React's update queue", () => {
  const view = mount(() => useChangedState<readonly number[]>([1, 2], sameList));
  const [, offer] = view.render();
  for (let i = 0; i < 100; i++) offer([1, 2]);
  expect(view.sets).toEqual([]);

  offer([1, 2, 3]);
  expect(view.sets.length).toBe(1);
  expect(view.render()[0]).toEqual([1, 2, 3]);
  offer([1, 2, 3]);
  offer((was) => was);
  expect(view.sets.length).toBe(1);

  offer((was) => [...was, 4]);
  expect(view.render()[0]).toEqual([1, 2, 3, 4]);
  expect(view.sets.length).toBe(2);
});
