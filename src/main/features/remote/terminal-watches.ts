import { randomUUID } from "node:crypto";
import {
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
  type TerminalUpdate,
} from "../../../../packages/remote-protocol/src";
import type { CliServices } from "../cli/context";
import { DeviceWatches } from "./device-watches";
import { fitsInFrame, RpcFailure } from "./room";
import { fitsAsResult, tabOf, unavailable } from "./serving/common";
import { DEFAULT_TERMINAL_LINES } from "./serving/terminal";

export const MAX_TERMINAL_WATCHES_PER_DEVICE = 4;

interface Watch {
  from: string;
  rev: number;
}

export interface TerminalWatchesDeps {
  services(): CliServices | null;
  notify(to: string, update: TerminalUpdate): Promise<boolean>;
}

export class TerminalWatches extends DeviceWatches<Watch> {
  constructor(private readonly deps: TerminalWatchesDeps) {
    super(deps.services, "terminal.unwatch", MAX_TERMINAL_WATCHES_PER_DEVICE);
  }

  async watch(
    from: string,
    { workspaceId, tabId, lines, ansi, scrolls }: RpcParams<"terminal.watch">,
  ): Promise<RpcResult<"terminal.watch">> {
    const services = this.servicesOrFail();
    await tabOf(services, workspaceId, tabId, ["terminal"]);
    await this.makeRoom(from);
    const watchId = randomUUID();
    this.watches.set(watchId, { from, rev: 0 });
    const { text, caret } = await services
      .ui("terminal.watch", {
        workspaceId,
        tabId,
        watchId,
        lines: lines ?? DEFAULT_TERMINAL_LINES,
        ...(ansi ? { ansi } : {}),
        ...(scrolls ? { scrolls } : {}),
      })
      .catch((error: unknown) => {
        this.watches.delete(watchId);
        return unavailable(error);
      });
    if (!this.watches.has(watchId)) {
      await this.stopInApp(watchId);
      throw new RpcFailure(RpcErrorCode.Unavailable, "the watch ended while it was opening");
    }
    const result = { text, watchId, ...(caret ? { caret } : {}) };
    if (fitsAsResult(result)) return result;
    await this.end(watchId);
    throw new RpcFailure(RpcErrorCode.Unavailable, "the terminal's text is too large to send");
  }

  async older(
    from: string,
    { watchId, before }: RpcParams<"terminal.older">,
  ): Promise<RpcResult<"terminal.older">> {
    const watch = this.owned(from, watchId);
    const older = await this.servicesOrFail()
      .ui("terminal.older", { watchId, ...(before === undefined ? {} : { before }) })
      .catch(unavailable);
    return { rev: watch.rev, ...older };
  }

  async unwatch(
    from: string,
    { watchId }: RpcParams<"terminal.unwatch">,
  ): Promise<RpcResult<"terminal.unwatch">> {
    await this.endOwned(from, watchId);
    return {};
  }

  async changed(watchId: string, change: Omit<TerminalUpdate, "watchId" | "rev">): Promise<void> {
    const watch = this.watches.get(watchId);
    if (!watch) {
      void this.stopInApp(watchId);
      return;
    }
    watch.rev += 1;
    const update: TerminalUpdate = { watchId, rev: watch.rev, ...change };
    if (fitsInFrame({ jsonrpc: "2.0", method: "terminal.update", params: update })) {
      await this.deps.notify(watch.from, update);
      return;
    }
    watch.rev += 1;
    await this.deps.notify(watch.from, { watchId, rev: watch.rev, start: 0, text: "" });
  }
}
