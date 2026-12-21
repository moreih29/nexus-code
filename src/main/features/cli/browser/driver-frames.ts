import type { WebContents } from "electron";
import { CdpDriverBase } from "./driver-base";
import { ANSWER_MS, delay, WAIT_POLL_MS } from "./driver-support";
import { type AxNode, FRAME_ROLES, frameKey, roleAndName, type SnapshotTree } from "./snapshot";

export interface PageTrees {
  readonly main: SnapshotTree;
  readonly frames: ReadonlyMap<string, SnapshotTree>;
}

interface FrameOwner {
  readonly owner: number;
  readonly parent?: string;
}

const MAX_FRAMES = 20;
const MAX_FRAME_DEPTH = 4;
const FRAME_ATTACH_MS = 1_000;

export abstract class CdpDriverFrames extends CdpDriverBase {
  protected readonly frameOwners = new WeakMap<WebContents, Map<string, FrameOwner>>();

  protected readonly autoAttached = new WeakMap<WebContents, Set<string>>();

  protected async pageTrees(contents: WebContents): Promise<PageTrees> {
    const { nodes } = await this.send<{ nodes: AxNode[] }>(contents, "Accessibility.getFullAXTree");
    const main: SnapshotTree = { nodes };
    const frames = new Map<string, SnapshotTree>();
    const queue: { tree: SnapshotTree; depth: number }[] = [{ tree: main, depth: 0 }];
    for (let next = queue.shift(); next; next = queue.shift()) {
      if (next.depth >= MAX_FRAME_DEPTH) continue;
      for (const node of next.tree.nodes) {
        if (frames.size >= MAX_FRAMES) return { main, frames };
        const owner = node.backendDOMNodeId;
        if (owner === undefined || node.ignored || !FRAME_ROLES.has(roleAndName(node).role)) {
          continue;
        }
        const child = await this.frameTree(contents, next.tree.session, owner).catch(() => null);
        if (!child) continue;
        frames.set(frameKey(next.tree.session, owner), child);
        queue.push({ tree: child, depth: next.depth + 1 });
      }
    }
    return { main, frames };
  }

  protected async frameTree(
    contents: WebContents,
    session: string | undefined,
    owner: number,
  ): Promise<SnapshotTree | null> {
    const { node } = await this.send<{ node: { frameId?: string } }>(
      contents,
      "DOM.describeNode",
      { backendNodeId: owner },
      ANSWER_MS,
      session,
    );
    const frameId = node.frameId;
    if (!frameId) return null;
    try {
      const local = await this.send<{ nodes: AxNode[] }>(
        contents,
        "Accessibility.getFullAXTree",
        { frameId },
        ANSWER_MS,
        session,
      );
      return { nodes: local.nodes, ...(session === undefined ? {} : { session }) };
    } catch {}
    const child = await this.frameSession(contents, session, frameId);
    if (!child) return null;
    let owners = this.frameOwners.get(contents);
    if (!owners) {
      owners = new Map();
      this.frameOwners.set(contents, owners);
    }
    owners.set(child, { owner, ...(session === undefined ? {} : { parent: session }) });
    const remote = await this.send<{ nodes: AxNode[] }>(
      contents,
      "Accessibility.getFullAXTree",
      {},
      ANSWER_MS,
      child,
    );
    return { nodes: remote.nodes, session: child };
  }

  protected async frameSession(
    contents: WebContents,
    parent: string | undefined,
    frameId: string,
  ): Promise<string | null> {
    const known = () => this.frameSessions.get(contents)?.get(frameId) ?? null;
    if (known()) return known();
    let attached = this.autoAttached.get(contents);
    if (!attached) {
      attached = new Set();
      this.autoAttached.set(contents, attached);
    }
    const key = parent ?? "";
    if (!attached.has(key)) {
      await this.send(
        contents,
        "Target.setAutoAttach",
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
        ANSWER_MS,
        parent,
      );
      attached.add(key);
    }
    const deadline = Date.now() + FRAME_ATTACH_MS;
    while (!known() && Date.now() < deadline) await delay(WAIT_POLL_MS / 5);
    return known();
  }

  protected async frameOffset(
    contents: WebContents,
    session: string | undefined,
  ): Promise<{ x: number; y: number }> {
    let x = 0;
    let y = 0;
    const owners = this.frameOwners.get(contents);
    for (let at = session; at !== undefined; ) {
      const frame = owners?.get(at);
      if (!frame) break;
      const { model } = await this.send<{ model: { content: number[] } }>(
        contents,
        "DOM.getBoxModel",
        { backendNodeId: frame.owner },
        ANSWER_MS,
        frame.parent,
      );
      x += model.content[0] ?? 0;
      y += model.content[1] ?? 0;
      at = frame.parent;
    }
    return { x, y };
  }
}
