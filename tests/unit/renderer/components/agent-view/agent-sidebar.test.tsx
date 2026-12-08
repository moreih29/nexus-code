import { expect, test } from "bun:test";
import type { KeyboardEvent } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fromSearch } from "../../../../../src/renderer/components/agent-view/agent-sidebar";
import { WorkspaceGroups } from "../../../../../src/renderer/components/agent-view/agent-sidebar-workspaces";
import type { Agents } from "../../../../../src/renderer/services/agent-view/agents";

const none = { families: [], byKey: new Map() } as unknown as Agents;

function workspaceGroups(remoteMatches: boolean): string {
  return renderToStaticMarkup(
    createElement(WorkspaceGroups, {
      agents: none,
      activity: new Map(),
      query: "deploy",
      remoteMatches,
    }),
  );
}

test("a search with no local match says so when no other computer matches either", () => {
  expect(workspaceGroups(false)).toContain("<p");
});

test("a search that only another computer's sessions match does not say nothing matched", () => {
  expect(workspaceGroups(true)).toBe("");
});

function enter(value: string) {
  let clicked = 0;
  let prevented = false;
  const list = { querySelector: () => ({ click: () => clicked++ }) } as unknown as HTMLElement;
  fromSearch(
    {
      key: "Enter",
      currentTarget: { value },
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as KeyboardEvent<HTMLInputElement>,
    list,
  );
  return { clicked, prevented };
}

test("Enter in a search box holding only spaces opens no row", () => {
  expect(enter("   ")).toEqual({ clicked: 0, prevented: false });
});

test("Enter in a search opens the first row", () => {
  expect(enter("deploy")).toEqual({ clicked: 1, prevented: true });
});
