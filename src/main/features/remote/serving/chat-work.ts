import {
  DEFAULT_WORK_ITEMS,
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../../packages/remote-protocol/src";
import { cutText } from "../../../../shared/util/cut-text";
import type { CliServices } from "../../cli/context";
import { MAX_MESSAGE_BYTES, RpcFailure } from "../room";
import { fitsAsResult, tabOf, unavailable } from "./common";

export async function chatWork(
  services: CliServices,
  { workspaceId, tabId, kind, before, limit }: RpcParams<"chat.work">,
): Promise<RpcResult<"chat.work">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  let count = limit ?? DEFAULT_WORK_ITEMS;
  for (;;) {
    const page = await services
      .ui("chat.work", {
        workspaceId,
        tabId,
        kind,
        ...(before !== undefined ? { before } : {}),
        limit: count,
      })
      .catch(unavailable);
    if (fitsAsResult(page)) return page;
    const got = page.tasks.length + page.agents.length;
    if (got <= 1) {
      throw new RpcFailure(RpcErrorCode.Unavailable, "that part of the list is too large to send");
    }
    count = Math.floor(got / 2);
  }
}

type WorkItem = RpcResult<"chat.workItem">;

function withTexts(item: WorkItem, most: number): WorkItem {
  let truncated = false;
  const cut = (text: string) => {
    if (text.length <= most) return text;
    truncated = true;
    return cutText(text, most);
  };
  const { task, agent } = item;
  const shorter: WorkItem = {
    ...(task
      ? {
          task: {
            ...task,
            description: cut(task.description),
            ...(task.summary ? { summary: cut(task.summary) } : {}),
            ...(task.activity ? { activity: cut(task.activity) } : {}),
          },
        }
      : {}),
    ...(agent
      ? {
          agent: {
            ...agent,
            description: cut(agent.description),
            ...(agent.prompt ? { prompt: cut(agent.prompt) } : {}),
          },
        }
      : {}),
  };
  return truncated ? { ...shorter, truncated: true } : shorter;
}

export async function chatWorkItem(
  services: CliServices,
  { workspaceId, tabId, kind, id }: RpcParams<"chat.workItem">,
): Promise<RpcResult<"chat.workItem">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  const item = await services
    .ui("chat.workItem", { workspaceId, tabId, kind, id })
    .catch(unavailable);
  if (!item) throw new RpcFailure(RpcErrorCode.NotFound, "that chat has no such work");
  let fitted = item;
  for (let most = MAX_MESSAGE_BYTES; !fitsAsResult(fitted); most = Math.floor(most / 2)) {
    fitted = withTexts(item, most);
  }
  return fitted;
}
