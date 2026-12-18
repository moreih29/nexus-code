import type { WebContents } from "electron";
import { CliError } from "../context";
import { CdpDriverBase } from "./driver-base";

import {
  type ActionResult,
  CONTAINS,
  DESCRIBE,
  DOWNLOAD_POLL_MS,
  DOWNLOAD_START_MS,
  delay,
  type EvaluateResult,
  LOAD_MS,
  type Located,
  label,
  NAVIGATION_START_MS,
  OBJECT_GROUP,
  once,
  PAGE_START_MS,
  type PageInfo,
  type PageMark,
  type PageSnapshot,
  type RemoteObject,
  type TabState,
  unsettledText,
  WAIT_POLL_MS,
} from "./driver-support";
import { type AxNode, buildSnapshot } from "./snapshot";

export abstract class CdpDriverLocate extends CdpDriverBase {
  protected async locate(contents: WebContents, state: TabState, target: string): Promise<Located> {
    if (/^e\d+$/.test(target)) {
      const ref = state.refs.get(target);
      if (!ref) {
        throw new CliError(
          state.refs.size === 0
            ? `no snapshot of this page yet, so no ${target}; take one with "nexus browser snapshot"`
            : `the last snapshot has no ${target}`,
        );
      }
      if (state.loads !== state.snapshotLoads) {
        throw new CliError(`the page has changed since the snapshot; take a new one for ${target}`);
      }
      const stale = new CliError(`${target} is no longer on the page; take a new snapshot`);
      let objectId: string | undefined;
      try {
        const res = await this.send<{ object: RemoteObject }>(contents, "DOM.resolveNode", {
          backendNodeId: ref.backendNodeId,
          objectGroup: OBJECT_GROUP,
        });
        objectId = res.object.objectId;
      } catch {
        throw stale;
      }
      if (
        !objectId ||
        !(await this.call<boolean>(contents, objectId, "function () { return this.isConnected; }"))
      ) {
        throw stale;
      }
      return { objectId, backendNodeId: ref.backendNodeId, label: label(ref, target) };
    }

    const res = await this.send<EvaluateResult>(contents, "Runtime.evaluate", {
      expression: `(() => { const all = document.querySelectorAll(${JSON.stringify(target)}); return all.length === 1 ? all[0] : all.length; })()`,
      objectGroup: OBJECT_GROUP,
    });
    if (res.exceptionDetails) {
      throw new CliError(`${target} is neither a ref such as e12 nor a CSS selector`, 2);
    }
    if (res.result.type === "number") {
      const count = res.result.value as number;
      throw new CliError(
        count === 0
          ? `nothing on the page matches ${target}`
          : `${count} elements match ${target}; narrow the selector, or use a ref from "nexus browser snapshot"`,
      );
    }
    const objectId = res.result.objectId as string;
    const { node } = await this.send<{ node: { backendNodeId: number } }>(
      contents,
      "DOM.describeNode",
      { objectId },
    );
    const name = await this.call<string>(contents, objectId, DESCRIBE);
    return { objectId, backendNodeId: node.backendNodeId, label: name };
  }

  protected async point(contents: WebContents, el: Located): Promise<{ x: number; y: number }> {
    await this.send(contents, "DOM.scrollIntoViewIfNeeded", {
      backendNodeId: el.backendNodeId,
    }).catch(() => {});
    let quads: number[][] = [];
    try {
      quads = (
        await this.send<{ quads: number[][] }>(contents, "DOM.getContentQuads", {
          backendNodeId: el.backendNodeId,
        })
      ).quads;
    } catch {}
    const quad = quads.find((q) => {
      const xs = [q[0], q[2], q[4], q[6]] as number[];
      const ys = [q[1], q[3], q[5], q[7]] as number[];
      return Math.max(...xs) - Math.min(...xs) >= 1 && Math.max(...ys) - Math.min(...ys) >= 1;
    });
    if (!quad) throw new CliError(`${el.label} is not visible on the page`);
    const x =
      ((quad[0] as number) + (quad[2] as number) + (quad[4] as number) + (quad[6] as number)) / 4;
    const y =
      ((quad[1] as number) + (quad[3] as number) + (quad[5] as number) + (quad[7] as number)) / 4;
    return { x, y };
  }

  protected async checkHit(
    contents: WebContents,
    el: Located,
    at: { x: number; y: number },
  ): Promise<void> {
    let hit: number;
    try {
      hit = (
        await this.send<{ backendNodeId: number }>(contents, "DOM.getNodeForLocation", {
          x: Math.round(at.x),
          y: Math.round(at.y),
          includeUserAgentShadowDOM: true,
        })
      ).backendNodeId;
    } catch {
      return;
    }
    if (hit === el.backendNodeId) return;
    const { object } = await this.send<{ object: RemoteObject }>(contents, "DOM.resolveNode", {
      backendNodeId: hit,
      objectGroup: OBJECT_GROUP,
    });
    if (!object.objectId) return;
    if (await this.call<boolean>(contents, el.objectId, CONTAINS, [{ objectId: object.objectId }]))
      return;
    const cover = await this.call<string>(contents, object.objectId, DESCRIBE);
    throw new CliError(`${el.label} is covered by ${cover}; close what covers it, or pass --force`);
  }

  protected mark(contents: WebContents): PageMark {
    return { url: contents.getURL(), navigations: this.navigations.get(contents) ?? 0 };
  }

  protected async after(
    contents: WebContents,
    text: string,
    before: PageMark,
  ): Promise<ActionResult> {
    await this.settleOn(contents);
    const started = (this.navigations.get(contents) ?? 0) !== before.navigations;
    if (started) await this.awaitDownload(contents);
    const url = contents.getURL();
    const navigated = url !== before.url;
    const download = started ? this.downloads.get(contents) : undefined;
    const lines = [text];
    if (navigated) lines.push(`Now at ${url}`);
    const unsettled = this.unsettled(contents);
    if (unsettled) lines.push(unsettled);
    if (download) {
      lines.push(`Downloading ${download.url} (${download.type}) to ${download.file}.`);
    }
    return {
      text: lines.join("\n"),
      url,
      title: contents.getTitle(),
      navigated,
      ...(download ? { download } : {}),
    };
  }

  protected async awaitDownload(contents: WebContents): Promise<void> {
    const until = Date.now() + DOWNLOAD_START_MS;
    while (
      this.uncommitted.has(contents) &&
      !this.downloads.has(contents) &&
      !contents.isDestroyed() &&
      Date.now() < until
    ) {
      await delay(DOWNLOAD_POLL_MS);
    }
  }

  protected unsettled(contents: WebContents): string | null {
    return unsettledText(this.dialogs.get(contents), contents.isLoading());
  }

  protected async settleOn(contents: WebContents): Promise<void> {
    if (!contents.isLoading()) await once(contents, "did-start-loading", NAVIGATION_START_MS);
    if (contents.isLoading()) await once(contents, "did-stop-loading", LOAD_MS);
  }

  protected checkLoadFailure(tabId: string): void {
    const failure = this.pageOf(tabId)?.loadFailure;
    if (failure?.description === "ERR_RENDER_PROCESS_GONE") {
      throw new CliError(`Page stopped at ${failure.url}. Reload the tab to try again.`);
    }
    if (failure) throw new CliError(`Could not load ${failure.url}: ${failure.description}`);
  }

  async settle(tabId: string): Promise<PageInfo | null> {
    const deadline = Date.now() + PAGE_START_MS;
    let page = this.pageOf(tabId);
    while (!page && Date.now() < deadline) {
      await delay(WAIT_POLL_MS);
      page = this.pageOf(tabId);
    }
    if (!page || page.contents.isDestroyed()) return null;
    const contents = page.contents;
    const done = this.driven.begin(contents);
    try {
      await this.settleOn(contents);
      this.checkLoadFailure(tabId);
      await this.awaitDownload(contents);
    } finally {
      done();
    }
    if (contents.isDestroyed()) return null;
    this.checkLoadFailure(tabId);
    const download = this.downloads.get(contents);
    const unsettled = this.unsettled(contents);
    return {
      url: contents.getURL(),
      title: contents.getTitle(),
      ...(download ? { download } : {}),
      ...(unsettled ? { unsettled } : {}),
    };
  }

  async snapshot(
    tabId: string,
    options: { maxLines: number; within?: string },
  ): Promise<PageSnapshot> {
    this.checkLoadFailure(tabId);
    return this.with(tabId, async (contents, state) => {
      if (contents.isLoading()) await once(contents, "did-stop-loading", LOAD_MS);
      this.checkLoadFailure(tabId);
      const within =
        options.within === undefined
          ? undefined
          : (await this.locate(contents, state, options.within)).backendNodeId;
      const { nodes } = await this.send<{ nodes: AxNode[] }>(
        contents,
        "Accessibility.getFullAXTree",
      );
      const snapshot = buildSnapshot(nodes, {
        maxLines: options.maxLines,
        ...(within === undefined ? {} : { within }),
      });
      state.refs = snapshot.refs;
      state.snapshotLoads = state.loads;
      return {
        url: contents.getURL(),
        title: contents.getTitle(),
        text: snapshot.text,
        omitted: snapshot.omitted,
      };
    });
  }

  protected async paint(tabId: string, contents: WebContents): Promise<void> {
    if (this.pageOf(tabId)?.active) return;
    await this.capture(tabId, contents, {
      format: "jpeg",
      quality: 1,
      clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 },
    });
  }
}
