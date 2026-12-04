import { afterEach, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useRemoteLinks } from "../../../../../src/renderer/components/agent-view/remote-links";
import { FileCard } from "../../../../../src/renderer/components/chat/answer-extras";
import { ChatLinksContext } from "../../../../../src/renderer/components/chat/chat-links";
import { ChatMarkdown } from "../../../../../src/renderer/components/chat/chat-markdown";
import * as fileLook from "../../../../../src/renderer/components/chat/file-look";
import {
  QuickLook,
  type QuickLookList,
} from "../../../../../src/renderer/components/chat/quick-look";
import { watchToasts } from "../../../../../src/renderer/components/ui/toast";
import {
  type ChatFiles,
  ChatFilesContext,
  FileLinkSourceContext,
  type LinkedFile,
  LinkGrantError,
} from "../../../../../src/renderer/services/chat/chat-files";
import * as domFinder from "../../../../../src/renderer/services/editor/preview/find/dom-finder";
import * as peerWorkspace from "../../../../../src/renderer/services/remote/peer-workspace";
import type { RemoteTarget } from "../../../../../src/renderer/state/stores/remote-view";
import { withTestDom } from "../../../../helpers/test-dom";

const target: RemoteTarget = {
  deviceId: "d1",
  deviceName: "qa-desk",
  workspaceId: "w1",
  workspaceName: "repo",
  path: "/repo",
  tabId: "t1",
  kind: "claude",
  title: "qa",
  cwd: "/repo",
};

const answer = { kind: "answer", itemKey: "a-1" } as const;

interface Seen {
  there: string[][];
  open: LinkedFile[];
  shows: (QuickLookList | null)[];
  toasts: string[];
}

type LookUpdate = QuickLookList | null | ((current: QuickLookList | null) => QuickLookList | null);

function capture(
  files: Partial<ChatFiles>,
  remoteTarget = target,
  model: Parameters<typeof useRemoteLinks>[1]["model"] = { items: [], tools: {}, agentItems: {} },
  onLook?: (look: LookUpdate) => void,
) {
  const seen: Seen = { there: [], open: [], shows: [], toasts: [] };
  const all = {
    access: null,
    epoch: 1,
    connection: 1,
    there: async (paths: readonly string[]) => {
      seen.there.push([...paths]);
      return new Set(paths);
    },
    picture: async () => ({ mediaType: "image/png", data: "" }),
    subscribePicture: () => () => {},
    ...files,
  } as ChatFiles;
  if (files.open) {
    const open = files.open;
    all.open = (link, purpose) => {
      seen.open.push(link);
      return open(link, purpose);
    };
  }
  let links: ReturnType<typeof useRemoteLinks> | undefined;
  function CaptureLinks() {
    links = useRemoteLinks(
      remoteTarget,
      { model },
      all,
      onLook ?? ((look) => seen.shows.push(look as QuickLookList | null)),
      () => true,
    );
    return null;
  }
  renderToStaticMarkup(<CaptureLinks />);
  const stop = watchToasts((toast) => seen.toasts.push(String(toast.message)));
  stops.push(stop);
  if (!links) throw new Error("no links");
  return { files: all, links, seen };
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("an image opens at once and gains the conversation's other images once they are found", async () => {
  const pasted = { mediaType: "image/png", data: "p" };
  const items = [
    { kind: "user", key: "u1", text: "@/tmp/a/before.png", images: [], state: "taken" },
    { kind: "user", key: "u2", text: "look", images: [pasted], state: "taken" },
  ] as unknown as Parameters<typeof useRemoteLinks>[1]["model"]["items"];
  let found: (paths: ReadonlySet<string>) => void = () => {};
  let look: QuickLookList | null = null;
  const { links } = capture(
    { there: () => new Promise((resolve) => (found = resolve)) },
    target,
    { items, tools: {}, agentItems: {} },
    (next) => {
      look = typeof next === "function" ? next(look) : next;
    },
  );
  links.openImages([pasted], 0);
  expect(look).toEqual({ files: ["image:1"], index: 0, images: { "image:1": pasted } });
  found(new Set(["/tmp/a/before.png"]));
  await settle();
  expect(look).toEqual({
    files: ["/tmp/a/before.png", "image:1"],
    index: 1,
    images: { "image:1": pasted },
  });
});

test("a step taken before the other images are found moves into the full gallery where it was", async () => {
  const pasted = { mediaType: "image/png", data: "p" };
  const second = { mediaType: "image/png", data: "q" };
  const items = [
    { kind: "user", key: "u1", text: "@/tmp/a/before.png", images: [], state: "taken" },
    { kind: "user", key: "u2", text: "look", images: [pasted], state: "taken" },
    { kind: "user", key: "u3", text: "@/tmp/a/after.png", images: [second], state: "taken" },
  ] as unknown as Parameters<typeof useRemoteLinks>[1]["model"]["items"];
  let found: (paths: ReadonlySet<string>) => void = () => {};
  let look: QuickLookList | null = null;
  const { links } = capture(
    { there: () => new Promise((resolve) => (found = resolve)) },
    target,
    { items, tools: {}, agentItems: {} },
    (next) => {
      look = typeof next === "function" ? next(look) : next;
    },
  );
  links.openImages([pasted], 0);
  const first = look as QuickLookList | null;
  expect(first?.files).toEqual(["image:1", "image:2"]);
  look = { ...first!, index: 1 };
  found(new Set(["/tmp/a/before.png", "/tmp/a/after.png"]));
  await settle();
  expect(look).toEqual({
    files: ["/tmp/a/before.png", "image:1", "image:2", "/tmp/a/after.png"],
    index: 2,
    images: { "image:1": pasted, "image:2": second },
  });
});

test("a click elsewhere while the other images are looked up keeps what it showed", async () => {
  const pasted = { mediaType: "image/png", data: "p" };
  const items = [
    { kind: "user", key: "u1", text: "@/tmp/a/before.png", images: [], state: "taken" },
    { kind: "user", key: "u2", text: "look", images: [pasted], state: "taken" },
  ] as unknown as Parameters<typeof useRemoteLinks>[1]["model"]["items"];
  let found: (paths: ReadonlySet<string>) => void = () => {};
  let look: QuickLookList | null = null;
  const { links } = capture(
    { there: () => new Promise((resolve) => (found = resolve)) },
    target,
    { items, tools: {}, agentItems: {} },
    (next) => {
      look = typeof next === "function" ? next(look) : next;
    },
  );
  links.openImages([pasted], 0);
  look = null;
  found(new Set(["/tmp/a/before.png"]));
  await settle();
  expect(look).toBeNull();
});

test("a click on a link outside the workspace asks for a grant and opens the path it gives", async () => {
  const { links, seen } = capture({ open: async () => "/outside/qa-a.txt" });
  const link = { href: "../outside/qa-a.txt:12", source: answer };
  links.openFile(link.href, { link });
  await settle();
  expect(seen.open).toEqual([link]);
  expect(seen.there).toEqual([]);
  expect(seen.shows).toEqual([
    { files: ["/outside/qa-a.txt"], index: 0, at: { path: "/outside/qa-a.txt", line: 12 } },
  ]);
});

test("a link the host already found readable inside the workspace opens without a grant", async () => {
  const { links, seen } = capture({
    open: async () => "/never",
    lastLink: () => ({ path: "/repo/bench/large.png", readable: true }),
  });
  const link = { href: "bench/large.png", source: answer };
  links.openFile(link.href, { link, gallery: [link.href] });
  await settle();
  expect(seen.open).toEqual([]);
  expect(seen.shows).toEqual([
    { files: ["/repo/bench/large.png"], index: 0, links: {}, granted: ["/repo/bench/large.png"] },
  ]);
});

test("a link the host found outside the workspace or unreadable still asks for a grant", async () => {
  for (const found of [
    { path: "/elsewhere/qa-a.txt", readable: true },
    { path: "/repo/qa-a.txt", readable: false },
    { blocked: true as const },
  ]) {
    const { links, seen } = capture({
      open: async () => "/repo/qa-a.txt",
      lastLink: () => found,
    });
    const link = { href: "qa-a.txt", source: answer };
    links.openFile(link.href, { link });
    await settle();
    expect(seen.open).toEqual([link]);
  }
});

test("a click on an absolute path inside the workspace reads it directly", async () => {
  const { links, seen } = capture({ open: async () => "/never" });
  links.openFile("/repo/src/a.ts", { link: { href: "/repo/src/a.ts", source: answer } });
  await settle();
  expect(seen.open).toEqual([]);
  expect(seen.shows).toEqual([{ files: ["/repo/src/a.ts"], index: 0 }]);
});

test.each([
  ["remote chat", ":7"],
  ["remote chat", "#L7"],
  ["QuickLook preview", ":7"],
  ["QuickLook preview", "#L7"],
])("%s keeps line 7 after granting a Windows link ending in %s", async (view, tail) => {
  const href = "C:\\x\\.y\\a.ts";
  const granted = "C:/x/.y/a.ts";
  const cwd = "C:/repo";
  const parent = `${cwd}/notes.md`;
  const text = `[outside](<${href}${tail}>)`;
  const workspaceId = peerWorkspace.peerWorkspaceId(target.deviceId, target.workspaceId);
  const { files, links, seen } = capture(
    {
      access: { scope: "qa-r6", signal: new AbortController().signal },
      open: async () => granted,
      resolve: async () => [{ path: granted, readable: false }],
    },
    { ...target, path: cwd, cwd },
  );
  const source = view === "remote chat" ? answer : { kind: "file", parent };
  const read = spyOn(peerWorkspace, "usePeerText").mockReturnValue({ kind: "text", text });
  const find = spyOn(domFinder, "createDomFinder").mockReturnValue({
    search() {},
    move() {},
    clear() {},
  });
  try {
    await withTestDom(async (host, root) => {
      await act(async () =>
        root.render(
          <ChatFilesContext.Provider value={files}>
            <ChatLinksContext.Provider value={links}>
              {view === "remote chat" ? (
                <FileLinkSourceContext.Provider value={answer}>
                  <ChatMarkdown text={text} workspaceId={workspaceId} cwd={cwd} rootPath={cwd} />
                </FileLinkSourceContext.Provider>
              ) : (
                <QuickLook
                  workspaceId={workspaceId}
                  peerRoot={cwd}
                  local={false}
                  area={null}
                  list={{ files: [parent], index: 0 }}
                  onIndex={() => {}}
                  onClose={() => {}}
                />
              )}
            </ChatLinksContext.Provider>
          </ChatFilesContext.Provider>,
        ),
      );
      if (view === "QuickLook preview") {
        await act(async () => {
          await import("../../../../../src/renderer/components/editor/preview/markdown-preview");
        });
      }
      const link = host.querySelector("a");
      expect(link?.textContent).toBe("outside");
      await act(async () => link?.click());
    });
  } finally {
    find.mockRestore();
    read.mockRestore();
  }
  expect(seen.open).toEqual([{ href, source }]);
  expect(seen.shows).toEqual([{ files: [granted], index: 0, at: { path: granted, line: 7 } }]);
});

test("an older host resolves the link here, as before", async () => {
  const { links, seen } = capture({});
  links.openFile("/outside/qa-a.txt", { link: { href: "/outside/qa-a.txt", source: answer } });
  await settle();
  expect(seen.open).toEqual([]);
  expect(seen.shows).toEqual([{ files: ["/outside/qa-a.txt"], index: 0 }]);
});

test("a network link that would fold into the workspace still goes to the grant host", async () => {
  const { links, seen } = capture({
    open: async () => {
      throw new LinkGrantError("network path refused", "forbidden");
    },
  });
  const link = { href: "//repo/share/../../repo/a.ts", source: answer };
  links.openFile(link.href, { link });
  await settle();
  expect(seen.open).toEqual([link]);
  expect(seen.there).toEqual([]);
  expect(seen.shows).toEqual([]);
});

test("a gallery opened from a card grants the card first and keeps its neighbours' links", async () => {
  const { links, seen } = capture({ open: async () => "/outside/qa-1.txt" });
  const one = { href: "qa-1.txt", source: answer };
  const two = { href: "/outside/qa-2.txt", source: answer };
  const gallery = ["/repo/qa-1.txt", "/outside/qa-2.txt"];
  links.openFile(gallery[0], {
    gallery,
    link: one,
    links: { [gallery[0]]: one, [gallery[1]]: two },
  });
  await settle();
  expect(seen.open).toEqual([one]);
  expect(seen.shows).toEqual([
    {
      files: ["/outside/qa-1.txt", "/outside/qa-2.txt"],
      index: 0,
      links: { "/outside/qa-1.txt": one, "/outside/qa-2.txt": two },
      granted: ["/outside/qa-1.txt"],
    },
  ]);
});

test("a link gone from the chat says so and opens nothing", async () => {
  const { links, seen } = capture({
    open: async () => {
      throw new LinkGrantError("gone", "not-found");
    },
  });
  links.openFile("x.txt", { link: { href: "x.txt", source: answer } });
  await settle();
  expect(seen.shows).toEqual([]);
  expect(seen.toasts).toHaveLength(1);
});

test("quick look asks for a grant before it reads a page the user stepped to", () => {
  const opened: LinkedFile[] = [];
  const files = {
    access: null,
    epoch: 1,
    connection: 1,
    there: async (paths: readonly string[]) => new Set(paths),
    picture: async () => ({ mediaType: "image/png", data: "" }),
    subscribePicture: () => () => {},
    resolve: async () => [],
    open: async (link: LinkedFile) => {
      opened.push(link);
      return "/outside/qa-2.txt";
    },
  } as ChatFiles;
  const two = { href: "/outside/qa-2.txt", source: answer };
  const look = (granted: string[]) =>
    renderToStaticMarkup(
      <ChatFilesContext.Provider value={files}>
        <QuickLook
          workspaceId="peer:d1:w1"
          peerRoot="/repo"
          local={false}
          area={null}
          list={{
            files: ["/outside/qa-2.txt"],
            index: 0,
            links: { "/outside/qa-2.txt": two },
            granted,
          }}
          onIndex={() => {}}
          onClose={() => {}}
        />
      </ChatFilesContext.Provider>,
    );
  const body = spyOn(fileLook, "FileLookBody").mockImplementation(() => null);
  try {
    expect(look([])).toContain("Loading");
    expect(body).not.toHaveBeenCalled();
    look(["/outside/qa-2.txt"]);
    expect(body).toHaveBeenCalled();
  } finally {
    body.mockRestore();
  }
});

test("quick look reads a stepped-to page the host found inside the workspace without a grant", () => {
  const opened: LinkedFile[] = [];
  const files = {
    access: null,
    epoch: 1,
    connection: 1,
    there: async (paths: readonly string[]) => new Set(paths),
    picture: async () => ({ mediaType: "image/png", data: "" }),
    subscribePicture: () => () => {},
    resolve: async () => [],
    lastLink: () => ({ path: "/repo/docs/qa-2.txt", readable: true }),
    open: async (link: LinkedFile) => {
      opened.push(link);
      return "/repo/docs/qa-2.txt";
    },
  } as ChatFiles;
  const body = spyOn(fileLook, "FileLookBody").mockImplementation(() => null);
  try {
    renderToStaticMarkup(
      <ChatFilesContext.Provider value={files}>
        <QuickLook
          workspaceId="peer:d1:w1"
          peerRoot="/repo"
          local={false}
          area={null}
          list={{
            files: ["/repo/docs/qa-2.txt"],
            index: 0,
            links: { "/repo/docs/qa-2.txt": { href: "docs/qa-2.txt", source: answer } },
            granted: [],
          }}
          onIndex={() => {}}
          onClose={() => {}}
        />
      </ChatFilesContext.Provider>,
    );
    expect(body).toHaveBeenCalled();
    expect(opened).toEqual([]);
  } finally {
    body.mockRestore();
  }
});

test("a card whose check failed says it could not load", () => {
  const card = renderToStaticMarkup(
    <FileCard path="/outside/qa.txt" workspaceId="peer:d1:w1" cwd="/repo" bare unread />,
  );
  expect(card).toContain("Couldn&#x27;t load");
  expect(
    renderToStaticMarkup(
      <FileCard path="/outside/qa.txt" workspaceId="peer:d1:w1" cwd="/repo" bare />,
    ),
  ).not.toContain("Couldn");
});
