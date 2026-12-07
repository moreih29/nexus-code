import type { AgentChannel } from "../../infra/agent/channel";
import { ChatHostBase } from "./host-base";
import {
  ATTACH_ROOM_BYTES,
  ATTACH_UNUSED_MS,
  log,
  namedRoot,
  UNNAMED_SCAN_TIMEOUT_MS,
} from "./host-support";

export abstract class ChatHostAttachments extends ChatHostBase {
  async pruneAttachments({
    workspaceId,
    keepTabIds,
    keepSlots,
    capOnly = false,
  }: {
    workspaceId: string;
    keepTabIds: string[];
    keepSlots?: string[];
    capOnly?: boolean;
  }): Promise<void> {
    const channel = await this.channelFor(workspaceId);
    const root = await this.askAttachRoot(channel);
    if (root === undefined) return;
    if (root === null) {
      if (!capOnly) await channel.call("chat.pruneAttachments", { workspaceId, keepTabIds });
      return;
    }
    if (!keepSlots) return;
    await this.removeWaitingAttachments(workspaceId, channel);
    await channel.call("chat.pruneAttachments", {
      workspaceId,
      keepTabIds,
      retain: {
        keep: keepSlots,
        maxAgeMs: capOnly ? 0 : ATTACH_UNUSED_MS,
        maxBytes: ATTACH_ROOM_BYTES,
      },
    });
  }

  async attachmentCall(
    method: "touchAttachments",
    args: { workspaceId: string; slots: string[] },
  ): Promise<void> {
    if (args.slots.length === 0) return;
    const channel = await this.channelFor(args.workspaceId);
    await channel.call(`chat.${method}`, args).catch((error: unknown) => {
      if ((error as { code?: unknown } | null)?.code !== "unsupported-method") throw error;
    });
  }

  async removeConversationAttachments({
    workspaceId,
    slots,
    exceptThread,
  }: {
    workspaceId: string;
    slots: string[];
    exceptThread?: { threadId: string; profileId?: string };
  }): Promise<void> {
    if (slots.length === 0) return;
    const except = exceptThread
      ? {
          exceptThreadId: exceptThread.threadId,
          exceptCodexHome: this.profileDir(workspaceId, "codex", exceptThread.profileId),
        }
      : {};
    const params = {
      workspaceId,
      slots,
      claudeDirs: this.profileDirs(workspaceId, "claude"),
      codexHomes: this.profileDirs(workspaceId, "codex"),
      ...except,
    };
    const channel = await this.channelFor(workspaceId);
    await channel
      .call("chat.removeUnnamedAttachments", params, { timeoutMs: UNNAMED_SCAN_TIMEOUT_MS })
      .catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code !== "unsupported-method") throw error;
      });
  }

  protected async removeWaitingAttachments(
    workspaceId: string,
    channel: AgentChannel,
  ): Promise<void> {
    const cleanups = this.options.attachCleanups;
    const host = this.options.workspaceManager.attachHost?.(workspaceId);
    if (!cleanups || !host) return;
    for (const removed of cleanups.waiting(host)) {
      try {
        await channel.call("chat.removeAttachments", {
          workspaceId: removed,
          slots: [],
          all: true,
        });
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== "unsupported-method") {
          log.warn(
            `could not remove removed workspace ${removed}'s attached files: ${String(error)}`,
          );
          continue;
        }
      }
      cleanups.remove(host, removed);
    }
  }

  protected async removeWorkspaceAttachments(
    workspaceId: string,
    channel: AgentChannel | null,
    host: string | null,
    deadline: number,
  ): Promise<void> {
    const wait = () => {
      if (host) this.options.attachCleanups?.add(host, workspaceId);
    };
    if (!channel || deadline <= Date.now()) return wait();
    const root = await this.askAttachRootBy(channel, deadline);
    if (root === null) return;
    const timeoutMs = deadline - Date.now();
    if (root === undefined || timeoutMs <= 0) return wait();
    try {
      await channel.call(
        "chat.removeAttachments",
        { workspaceId, slots: [], all: true },
        { timeoutMs },
      );
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "unsupported-method") return;
      log.warn(
        `could not remove removed workspace ${workspaceId}'s attached files: ${String(error)}`,
      );
      wait();
    }
  }

  async attachRoot(workspaceId: string): Promise<string | null> {
    const channel = await this.options.workspaceManager
      .peekAgentChannel?.(workspaceId)
      .catch(() => null);
    if (!channel) return null;
    return (await this.askAttachRoot(channel)) ?? null;
  }

  protected askAttachRoot(channel: AgentChannel): Promise<string | null | undefined> {
    const known = this.attachRoots.get(channel);
    if (known) return known;
    const asked = channel.ready
      .then(() => channel.call<{ root?: unknown }>("chat.attachRoot", {}))
      .then(
        (result) => namedRoot(result?.root),
        (error: unknown) => {
          if ((error as { code?: unknown } | null)?.code === "unsupported-method") return null;
          this.attachRoots.delete(channel);
          return undefined;
        },
      );
    this.attachRoots.set(channel, asked);
    return asked;
  }

  protected async askAttachRootBy(
    channel: AgentChannel,
    deadline: number,
  ): Promise<string | null | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), undefined);
    });
    try {
      return await Promise.race([this.askAttachRoot(channel), late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
