import { randomUUID } from "node:crypto";
import {
  type ChatUpdate,
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../packages/remote-protocol/src";
import { createLogger } from "../../../shared/log/main";
import { shortId } from "../../../shared/util/short-id";
import type { CliServices } from "../cli/context";
import { DeviceWatches } from "./device-watches";
import { fitsInFrame, RpcFailure } from "./room";
import {
  cutResults,
  DEFAULT_READ_ITEMS,
  fitOversizeCodexChildren,
  fitPage,
} from "./serving/chat-details";
import { fitsAsResult, tabOf, unavailable } from "./serving/common";
import { fitTexts } from "./serving/cut-texts";
import { fitPanel, MAX_PANEL_BYTES } from "./serving/fit-panel";

const log = createLogger("remote-chat-watches");

export const MAX_WATCHES_PER_DEVICE = 8;

interface Watch {
  from: string;
  rev: number;
  total: number;
}

export interface ChatWatchesDeps {
  services(): CliServices | null;
  notify(to: string, update: ChatUpdate): Promise<boolean>;
}

function fitsAsUpdate(update: ChatUpdate): boolean {
  return fitsInFrame({ jsonrpc: "2.0", method: "chat.update", params: update });
}

export function fitUpdate(update: ChatUpdate): ChatUpdate | null {
  const short = { ...update, tools: cutResults(update.tools, 1024) };
  if (fitsAsUpdate(short)) return short;
  const { status, items, tools, tasks, agentItems, agentItemChanges } = short;
  const texts = fitTexts(
    {
      items,
      tools,
      tasks,
      agentItems,
      ...(status ? { status } : {}),
      ...(agentItemChanges ? { agentItemChanges } : {}),
    },
    (cut) => fitsAsUpdate({ ...short, ...cut }),
  );
  return texts && { ...short, ...texts };
}

export class ChatWatches extends DeviceWatches<Watch> {
  constructor(private readonly deps: ChatWatchesDeps) {
    super(deps.services, "chat.unwatch", MAX_WATCHES_PER_DEVICE);
  }

  async watch(from: string, params: RpcParams<"chat.watch">): Promise<RpcResult<"chat.watch">> {
    try {
      return await this.open(from, params);
    } catch (error) {
      log.warn(
        `Could not watch a chat tab=${shortId(params.tabId)} peer=${shortId(from)}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }

  private async open(
    from: string,
    { workspaceId, tabId, limit, appends, work }: RpcParams<"chat.watch">,
  ): Promise<RpcResult<"chat.watch">> {
    const services = this.servicesOrFail();
    await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
    await this.makeRoom(from);
    let count = limit ?? DEFAULT_READ_ITEMS;
    for (;;) {
      const watchId = randomUUID();
      this.watches.set(watchId, { from, rev: 0, total: 0 });
      const page = await services
        .ui("chat.watch", {
          workspaceId,
          tabId,
          watchId,
          limit: count,
          ...(appends ? { appends: true } : {}),
          ...(work ? { work: true } : {}),
        })
        .catch((error: unknown) => {
          this.watches.delete(watchId);
          return unavailable(error);
        });
      const watch = this.watches.get(watchId);
      if (!watch) {
        await this.stopInApp(watchId);
        throw new RpcFailure(RpcErrorCode.Unavailable, "the watch ended while it was opening");
      }
      watch.total = page.total;
      const result = {
        ...page,
        ...(page.panel ? { panel: fitPanel(page.panel, MAX_PANEL_BYTES) } : {}),
        watchId,
      };
      if (fitsAsResult(result)) return result;
      const fittedChildren = fitOversizeCodexChildren(result);
      if (fittedChildren) return fittedChildren;
      const fitted = page.items.length <= 1 ? fitPage(result) : null;
      if (fitted) return fitted;
      await this.end(watchId);
      if (page.items.length <= 1) {
        throw new RpcFailure(
          RpcErrorCode.Unavailable,
          "that part of the chat is too large to send",
        );
      }
      count = Math.max(1, Math.floor(page.items.length / 2));
    }
  }

  async unwatch(
    from: string,
    { watchId }: RpcParams<"chat.unwatch">,
  ): Promise<RpcResult<"chat.unwatch">> {
    await this.endOwned(from, watchId);
    return {};
  }

  async changed(watchId: string, change: Omit<ChatUpdate, "watchId" | "rev">): Promise<void> {
    const watch = this.watches.get(watchId);
    if (!watch) {
      void this.stopInApp(watchId);
      return;
    }
    watch.rev += 1;
    watch.total = change.total;
    const update: ChatUpdate = {
      watchId,
      rev: watch.rev,
      ...change,
      ...(change.panel ? { panel: fitPanel(change.panel, MAX_PANEL_BYTES) } : {}),
      ...(change.panelPatch
        ? {
            panelPatch: {
              ...change.panelPatch,
              set: fitPanel(change.panelPatch.set, MAX_PANEL_BYTES),
            },
          }
        : {}),
    };
    if (fitsAsUpdate(update)) {
      await this.deps.notify(watch.from, update);
      return;
    }
    const fitted = fitUpdate(update);
    if (fitted) {
      await this.deps.notify(watch.from, fitted);
      return;
    }
    log.warn(`Skipped a chat update too large to send peer=${shortId(watch.from)}`);
    watch.rev += 1;
    await this.deps.notify(watch.from, {
      watchId,
      rev: watch.rev,
      total: change.total,
      items: [],
      tools: {},
      tasks: {},
      agentItems: {},
    });
  }
}
