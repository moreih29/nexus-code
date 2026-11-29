import { expect, test } from "bun:test";
import * as React from "react";
import {
  type ChatLinks,
  ChatLinksContext,
} from "../../../../../src/renderer/components/chat/chat-links";
import { ChatMarkdown } from "../../../../../src/renderer/components/chat/chat-markdown";

type Deps = React.DependencyList | undefined;

function mountHooks(contexts: Map<unknown, unknown>) {
  const slots: unknown[] = [];
  let index = 0;
  const same = (a: Deps, b: Deps) =>
    a !== undefined &&
    b !== undefined &&
    a.length === b.length &&
    a.every((v, i) => Object.is(v, b[i]));
  const memo = (create: () => unknown, deps: Deps) => {
    const slot = index++;
    const was = slots[slot] as { value: unknown; deps: Deps } | undefined;
    if (was && same(was.deps, deps)) return was.value;
    const value = create();
    slots[slot] = { value, deps };
    return value;
  };
  const dispatcher = {
    useContext: (context: unknown) =>
      contexts.has(context)
        ? contexts.get(context)
        : (context as { _currentValue: unknown })._currentValue,
    useMemo: memo,
    useCallback: (callback: unknown, deps: Deps) => memo(() => callback, deps),
    useRef(initial: unknown) {
      const slot = index++;
      slots[slot] ??= { current: initial };
      return slots[slot];
    },
    useState(initial: unknown) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = typeof initial === "function" ? initial() : initial;
      return [slots[slot], () => {}];
    },
    useEffect() {},
    useDebugValue() {},
  };
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  return (render: () => React.ReactElement) => {
    index = 0;
    const previous = internals.H;
    internals.H = dispatcher;
    try {
      return render();
    } finally {
      internals.H = previous;
    }
  };
}

test("new chat links keep the markdown's link and image components, so links do not mount again", () => {
  const contexts = new Map<unknown, unknown>();
  const run = mountHooks(contexts);
  const inner = (ChatMarkdown as unknown as { type: (props: object) => React.ReactElement }).type;
  const props = { text: "See [a](src/a.ts).", workspaceId: "ws", cwd: "/w", rootPath: "/w" };
  const componentsOf = (element: React.ReactElement) =>
    (
      React.Children.toArray(
        (element.props as { children: React.ReactNode }).children,
      )[0] as React.ReactElement<{ components: unknown }>
    ).props.components;

  contexts.set(ChatLinksContext, { openFile() {} } as unknown as ChatLinks);
  const first = componentsOf(run(() => inner(props)));
  contexts.set(ChatLinksContext, { openFile() {} } as unknown as ChatLinks);
  const second = componentsOf(run(() => inner(props)));
  expect(second).toBe(first);
});
