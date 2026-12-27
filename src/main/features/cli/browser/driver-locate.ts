import type { WebContents } from "electron";
import { mayLackLocalNetworkAccess } from "../../../../shared/system/privacy";
import { type LeaveAsk, leaveAsk } from "../../browser/leave-guard";
import { CliError } from "../context";
import { type ConsoleEntry, failureText } from "./console-log";
import type { PageTrees } from "./driver-frames";
import {
  type ActionResult,
  ANSWER_MS,
  CONTAINS,
  DESCRIBE,
  DOWNLOAD_POLL_MS,
  DOWNLOAD_START_MS,
  delay,
  type EvaluateResult,
  LEAVE_ASKED,
  LOAD_MS,
  type Located,
  label,
  MAX_ELEMENTS,
  NAVIGATION_START_MS,
  OBJECT_GROUP,
  once,
  openedText,
  PAGE_START_MS,
  type PageInfo,
  type PageMark,
  type PageSnapshot,
  type PageText,
  type RemoteObject,
  type SnapshotRequest,
  type TabState,
  TEXT_OF,
  unsettledText,
  WAIT_POLL_MS,
} from "./driver-support";
import { CdpDriverWatch } from "./driver-watch";
import { buildSnapshot, roleAndName } from "./snapshot";

const LOCAL_NETWORK_HINT =
  "macOS may be blocking NexusCode: ask the user to check System Settings > Privacy & Security > Local Network";

export abstract class CdpDriverLocate extends CdpDriverWatch {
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
        const res = await this.send<{ object: RemoteObject }>(
          contents,
          "DOM.resolveNode",
          { backendNodeId: ref.backendNodeId, objectGroup: OBJECT_GROUP },
          ANSWER_MS,
          ref.session,
        );
        objectId = res.object.objectId;
      } catch {
        throw stale;
      }
      const connected =
        objectId &&
        (await this.call<boolean>(
          contents,
          objectId,
          "function () { return this.isConnected; }",
          [],
          ref.session,
        ).catch(() => false));
      if (!objectId || !connected) throw stale;
      return {
        objectId,
        backendNodeId: ref.backendNodeId,
        label: label(ref, target),
        ...(ref.session === undefined ? {} : { session: ref.session }),
        ...(ref.framed ? { framed: true } : {}),
      };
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

  protected async elements(
    contents: WebContents,
    state: TabState,
    target: string,
    trees: () => Promise<PageTrees>,
  ): Promise<Located[]> {
    if (/^e\d+$/.test(target)) return [await this.locate(contents, state, target)];
    const res = await this.send<EvaluateResult>(contents, "Runtime.evaluate", {
      expression: `Array.from(document.querySelectorAll(${JSON.stringify(target)})).slice(0, ${MAX_ELEMENTS})`,
      objectGroup: OBJECT_GROUP,
    });
    const found: Located[] = [];
    if (!res.exceptionDetails && res.result.objectId) {
      const { result } = await this.send<{ result: { name: string; value?: RemoteObject }[] }>(
        contents,
        "Runtime.getProperties",
        { objectId: res.result.objectId, ownProperties: true },
      );
      for (const { name, value } of result) {
        if (!/^\d+$/.test(name) || !value?.objectId) continue;
        const { node } = await this.send<{ node: { backendNodeId: number } }>(
          contents,
          "DOM.describeNode",
          { objectId: value.objectId },
        );
        const described = await this.call<string>(contents, value.objectId, DESCRIBE);
        found.push({
          objectId: value.objectId,
          backendNodeId: node.backendNodeId,
          label: described,
        });
      }
    }
    if (found.length > 0) return found;
    const role = target.trim().toLowerCase();
    const { main, frames } = await trees();
    for (const tree of [main, ...frames.values()]) {
      for (const node of tree.nodes) {
        const backendNodeId = node.backendDOMNodeId;
        if (found.length >= MAX_ELEMENTS) return found;
        if (node.ignored || backendNodeId === undefined) continue;
        const named = roleAndName(node);
        if (named.role.toLowerCase() !== role) continue;
        const { object } = await this.send<{ object: RemoteObject }>(
          contents,
          "DOM.resolveNode",
          { backendNodeId, objectGroup: OBJECT_GROUP },
          ANSWER_MS,
          tree.session,
        ).catch(() => ({ object: { type: "undefined" } as RemoteObject }));
        if (!object.objectId) continue;
        found.push({
          objectId: object.objectId,
          backendNodeId,
          label: named.name === "" ? named.role : `${named.role} ${JSON.stringify(named.name)}`,
          ...(tree.session === undefined ? {} : { session: tree.session }),
          ...(tree === main ? {} : { framed: true }),
        });
      }
    }
    if (found.length > 0) return found;
    throw new CliError(
      res.exceptionDetails
        ? `${target} is neither a ref such as e12, a CSS selector nor a role on the page`
        : `nothing on the page matches ${target}, as a CSS selector or a role`,
    );
  }

  protected async point(contents: WebContents, el: Located): Promise<{ x: number; y: number }> {
    await this.send(
      contents,
      "DOM.scrollIntoViewIfNeeded",
      { backendNodeId: el.backendNodeId },
      ANSWER_MS,
      el.session,
    ).catch(() => {});
    let quads: number[][] = [];
    try {
      quads = (
        await this.send<{ quads: number[][] }>(
          contents,
          "DOM.getContentQuads",
          { backendNodeId: el.backendNodeId },
          ANSWER_MS,
          el.session,
        )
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
    if (el.framed) return;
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

  protected logOf(contents: WebContents): readonly ConsoleEntry[] {
    for (const known of this.consoles.values()) {
      if (known.contents === contents) return known.log.read(false);
    }
    return [];
  }

  protected failure(contents: WebContents, before: PageMark): string | null {
    return failureText(this.logOf(contents), before.logged);
  }

  protected mark(contents: WebContents): PageMark {
    return {
      url: contents.getURL(),
      navigations: this.navigations.get(contents) ?? 0,
      download: this.downloads.get(contents),
      opened: this.openedPages.get(contents)?.length ?? 0,
      ask: leaveAsk(contents),
      logged: this.logOf(contents).at(-1),
    };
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
    const seen = this.downloads.get(contents);
    const download = seen === before.download ? undefined : seen;
    const lines = [text];
    if (navigated) lines.push(`Now at ${url}`);
    const unsettled = this.unsettled(contents, before.ask);
    if (unsettled) lines.push(unsettled);
    for (const page of (this.openedPages.get(contents) ?? []).slice(before.opened)) {
      lines.push(openedText(page));
    }
    const failure = this.failure(contents, before);
    if (failure) lines.push(failure);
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

  protected unsettled(contents: WebContents, known?: LeaveAsk): string | null {
    const ask = leaveAsk(contents);
    if (ask && ask !== known) return LEAVE_ASKED;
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
    if (failure) {
      const hint = mayLackLocalNetworkAccess(process.platform, failure)
        ? `. ${LOCAL_NETWORK_HINT}`
        : "";
      throw new CliError(`Could not load ${failure.url}: ${failure.description}${hint}`);
    }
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

  async snapshot(tabId: string, options: SnapshotRequest): Promise<PageSnapshot> {
    this.checkLoadFailure(tabId);
    return this.with(tabId, async (contents, state) => {
      if (contents.isLoading()) await once(contents, "did-stop-loading", LOAD_MS);
      this.checkLoadFailure(tabId);
      const trees = await this.pageTrees(contents);
      const within =
        options.within === undefined
          ? undefined
          : (await this.elements(contents, state, options.within, async () => trees)).map((el) => ({
              backendNodeId: el.backendNodeId,
              ...(el.session === undefined ? {} : { session: el.session }),
            }));
      const snapshot = buildSnapshot(trees.main, {
        maxLines: options.maxLines,
        frames: trees.frames,
        ...(within === undefined ? {} : { within }),
        ...(options.find === undefined ? {} : { find: options.find }),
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

  async text(tabId: string, target?: string): Promise<PageText> {
    this.checkLoadFailure(tabId);
    return this.with(tabId, async (contents, state) => {
      if (contents.isLoading()) await once(contents, "did-stop-loading", LOAD_MS);
      this.checkLoadFailure(tabId);
      const page = { url: contents.getURL(), title: contents.getTitle() };
      if (target === undefined) {
        const res = await this.send<EvaluateResult>(contents, "Runtime.evaluate", {
          expression: "(document.body || document.documentElement).innerText",
          returnByValue: true,
        });
        return { ...page, texts: [{ label: "the page", text: String(res.result.value ?? "") }] };
      }
      const found = await this.elements(contents, state, target, () => this.pageTrees(contents));
      const texts = [];
      for (const el of found) {
        const text = await this.call<string>(contents, el.objectId, TEXT_OF, [], el.session);
        texts.push({
          label: el.label,
          text: String(text ?? "") || (await this.frameText(contents, el)),
        });
      }
      return { ...page, texts };
    });
  }

  protected async frameText(contents: WebContents, el: Located): Promise<string> {
    const owners = this.frameOwners.get(contents);
    const child = [...(owners ?? [])].find(
      ([, frame]) => frame.owner === el.backendNodeId && frame.parent === el.session,
    )?.[0];
    if (child === undefined) return "";
    const res = await this.send<EvaluateResult>(
      contents,
      "Runtime.evaluate",
      { expression: "(document.body || document.documentElement).innerText", returnByValue: true },
      ANSWER_MS,
      child,
    ).catch(() => null);
    return String(res?.result.value ?? "");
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
