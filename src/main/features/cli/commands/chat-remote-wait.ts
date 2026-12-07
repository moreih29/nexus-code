import {
  MAX_WAIT_MS as MAX_REQUEST_WAIT_MS,
  type RemoteSession,
  type RpcParams,
} from "../../../../../packages/remote-protocol/src";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { shortId } from "../../../../shared/util/short-id";
import { remoteControlCommand, remoteControlOutput } from "../../chat/remote-control";
import { CliUsageError, type ParsedArgs } from "../args";
import { type CliContext, type CliDevice, CliError } from "../context";
import { type CliOutput, output } from "../registry";
import {
  agentSenderOf,
  askDevice,
  askPeerCli,
  changePeerCli,
  deviceRef,
  type PeerTab,
  requirePeerCli,
  resolvePeerTab,
} from "../remote";
import { WAIT_POLL_MS, type WaitResult } from "../wait";
import { chatStateText } from "./chat-text";

export async function peerCliChat(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  selector: string,
) {
  requirePeerCli(ctx, device);
  const peer = await resolvePeerTab(
    ctx,
    device,
    flags.workspace as string | undefined,
    selector,
    CHATS,
  );
  return { peer, ref: target(peer), json: targetJson(peer), title: named(peer) };
}

export async function peerChatTool(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  selector: string,
  ref: string,
) {
  const target = await peerCliChat(ctx, device, flags, selector);
  const tool = await askPeerCli(ctx, device, "chat.tool", {
    ...target.ref,
    toolUseId: ref,
    cli: true,
  });
  return {
    ref: target.json,
    tool: {
      i: tool.index ?? Number(ref),
      toolUseId: tool.id,
      name: tool.name,
      status: tool.status,
      input: tool.input,
      ...(tool.parentToolUseId ? { parentToolUseId: tool.parentToolUseId } : {}),
      ...(tool.result ? { result: tool.result } : {}),
    },
  };
}

export const CHATS: readonly RemoteSession["kind"][] = ["claude", "codex"];
export const MAX_ITEMS = 5_000;

export function targetJson(peer: PeerTab) {
  return {
    tabId: peer.session.tabId,
    workspaceId: peer.workspace.id,
    device: deviceRef(peer.device),
  };
}

export function target(peer: PeerTab) {
  return { workspaceId: peer.workspace.id, tabId: peer.session.tabId };
}

export function agentOf(session: RemoteSession): ChatAgent {
  return session.kind === "codex" ? "codex" : "claude";
}

export function named(peer: PeerTab): string {
  return `${peer.session.title} (${shortId(peer.session.tabId)}) on "${peer.device.name}"`;
}

function wentAway(error: unknown): boolean {
  return error instanceof CliError && error.exitCode === 3;
}

async function waitOnPeerChats(
  ctx: CliContext,
  peers: readonly PeerTab[],
  timeoutMs: number,
  after?: number,
): Promise<WaitResult & { peer?: PeerTab }> {
  const { clock } = ctx.services;
  const deadline = clock.now() + timeoutMs;
  const controller = new AbortController();
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  const poll = async (
    peer: PeerTab,
    slice: number,
  ): Promise<(WaitResult & { peer: PeerTab }) | null> => {
    let answer: Awaited<ReturnType<typeof askDevice<"chat.wait">>>;
    try {
      answer = await askDevice(
        ctx,
        peer.device,
        "chat.wait",
        { ...target(peer), timeoutMs: slice, ...(after === undefined ? {} : { after }) },
        signal,
      );
    } catch (error) {
      if (!wentAway(error)) throw error;
      return {
        done: false,
        state: "offline",
        text: `${(error as Error).message}: stopped waiting on ${peer.session.title}. Wait again when it is back.`,
        peer,
      };
    }
    if (!answer.done) return null;
    const text =
      answer.state === "closed"
        ? `${peer.session.title} was closed.`
        : chatStateText(peer.session, {
            agent: agentOf(peer.session),
            state: answer.state,
            ...(answer.message ? { message: answer.message } : {}),
          });
    return {
      done: true,
      state: answer.state,
      text,
      ...(answer.message ? { message: answer.message } : {}),
      peer,
    };
  };
  try {
    let first = true;
    while (!signal.aborted && (first || clock.now() < deadline)) {
      first = false;
      const asked = clock.now();
      const slice =
        peers.length === 1 ? Math.max(1, Math.min(MAX_REQUEST_WAIT_MS, deadline - asked)) : 1;
      const results = await Promise.all(peers.map((peer) => poll(peer, slice)));
      if (signal.aborted) break;
      const result = results.find((outcome) => outcome !== null);
      if (result) return result;
      const now = clock.now();
      const pause = Math.min(WAIT_POLL_MS, deadline - now);
      if (pause > 0 && (slice === 1 || now - asked < slice / 2)) await clock.sleep(pause);
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  const which = peers.length === 1 ? (peers[0] as PeerTab).session.title : "every tab";
  return {
    done: false,
    state: "timeout",
    text: `${which} was still working when the wait ran out; see it with "nexus chat read".`,
  };
}

export function peerWaitOutput(
  text: string,
  json: Record<string, unknown>,
  result: WaitResult,
): CliOutput {
  return output(
    text,
    { ...json, state: result.state, ...(result.message ? { message: result.message } : {}) },
    result.done ? {} : { exitCode: result.state === "offline" ? 3 : 124 },
  );
}

export async function sendToPeer(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  selector: string,
  text: string,
  timeoutMs: number | null,
  when?: "now" | "after",
  images: Pick<RpcParams<"chat.attach">, "mediaType" | "data">[] = [],
): Promise<CliOutput> {
  const peer = await resolvePeerTab(
    ctx,
    device,
    flags.workspace as string | undefined,
    selector,
    CHATS,
  );
  if (
    peer.session.kind === "claude" &&
    remoteControlCommand(text) &&
    !images.length &&
    (timeoutMs !== null || when === "after")
  ) {
    throw new CliUsageError("Remote Control is a setting change; omit --wait and --after");
  }
  const attachments: string[] = [];
  for (const image of images) {
    const { attachmentId } = await changePeerCli(ctx, device, "chat.attach", {
      ...target(peer),
      ...image,
    });
    attachments.push(attachmentId);
  }
  const from = { ...(await agentSenderOf(ctx)), waits: timeoutMs !== null };
  const { at, heldId, remoteControl } = await askDevice(ctx, device, "chat.send", {
    ...target(peer),
    text,
    from,
    ...(when ? { when } : {}),
    ...(attachments.length ? { attachments } : {}),
  });
  if (remoteControl) return remoteControlOutput(named(peer), targetJson(peer), remoteControl);
  const sent = heldId ? `Held by ${named(peer)}, as ${heldId}.` : `Sent to ${named(peer)}.`;
  const json = { ...targetJson(peer), text, ...(heldId ? { heldId } : {}) };
  if (timeoutMs === null) return output(sent, json);
  const result = await waitOnPeerChats(ctx, [peer], timeoutMs, at);
  return peerWaitOutput(`${sent}\n${result.text}`, json, result);
}

export async function waitOnPeer(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  selectors: readonly string[],
  timeoutMs: number,
): Promise<CliOutput> {
  const peers: PeerTab[] = [];
  for (const selector of selectors) {
    const peer = await resolvePeerTab(
      ctx,
      device,
      flags.workspace as string | undefined,
      selector,
      CHATS,
    );
    if (!peers.some((p) => p.session.tabId === peer.session.tabId)) peers.push(peer);
  }
  const result = await waitOnPeerChats(ctx, peers, timeoutMs);
  const which = result.peer ?? (peers.length === 1 ? peers[0] : undefined);
  return peerWaitOutput(
    result.text,
    which ? targetJson(which) : { device: deviceRef(device) },
    result,
  );
}
