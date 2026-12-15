import { MAX_READ_ITEMS } from "../../../../../packages/remote-protocol/src";
import type { CliChatEntry, CliChatInfo } from "../../../../shared/cli/ui";
import type { ChatAgent } from "../../../../shared/sessions/task-agent";
import { shortId } from "../../../../shared/util/short-id";
import { CliUsageError, type ParsedArgs } from "../args";
import { type CliContext, type CliDevice, CliError } from "../context";
import { type CliOutput, output } from "../registry";
import {
  agentSenderOf,
  askDevice,
  changePeerCli,
  deviceRef,
  type PeerTab,
  peerSessions,
  pickPeerWorkspace,
  requirePeerCli,
  resolvePeerTab,
} from "../remote";
import { type CliAttached, peerAttachmentIds } from "./chat-attach";
import {
  agentOf,
  CHATS,
  MAX_ITEMS,
  named,
  peerCliChat,
  target,
  targetJson,
} from "./chat-remote-wait";
import { AGENT_NAMES, choicesText } from "./chat-text";

export interface PeerReadQuery {
  readonly messages?: number;
  readonly since?: number;
  readonly subagents: boolean;
}

export async function readPeerChat(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  selector: string,
  query: PeerReadQuery,
): Promise<{
  peer: PeerTab;
  info: CliChatInfo;
  entries: CliChatEntry[];
  end: number;
  nextSince?: number;
}> {
  const peer = await resolvePeerTab(
    ctx,
    device,
    flags.workspace as string | undefined,
    selector,
    CHATS,
  );
  const readPage = (limit: number, before?: number) =>
    askDevice(
      ctx,
      device,
      "chat.read",
      { ...target(peer), limit, ...(before === undefined ? {} : { before }) },
      ctx.signal,
    );
  let page = await readPage(Math.min(query.messages ?? MAX_READ_ITEMS, MAX_READ_ITEMS));
  const { total } = page;
  const end = total - 1;
  const since = query.since !== undefined && query.since <= end ? query.since : -1;
  const first = Math.max(since + 1, total - (query.messages ?? total));
  const stop = Math.min(total, first + MAX_ITEMS);
  const readBefore = async (before: number) => {
    const previous = await readPage(Math.min(before - first, MAX_READ_ITEMS), before);
    if (previous.items.length === 0 || previous.start + previous.items.length !== before) {
      throw new CliError("the remote conversation changed while reading; run chat read again");
    }
    return previous;
  };
  if (stop < total) page = await readBefore(stop);
  while (page.start > first) {
    const before = await readBefore(page.start);
    page = {
      ...page,
      start: before.start,
      items: [...before.items, ...page.items],
      tools: { ...before.tools, ...page.tools },
    };
  }
  const { entries: all } = await ctx.services.ui("chat.pageEntries", {
    page,
    ...(query.subagents ? { subagents: true } : {}),
  });
  const selected = all.filter((entry) => entry.i >= first);
  const entries = query.messages === undefined ? selected : selected.slice(-query.messages);
  const now = await askDevice(ctx, device, "chat.wait", { ...target(peer), timeoutMs: 1 });
  const info: CliChatInfo = {
    agent: page.status.agent,
    state: now.state === "closed" ? "idle" : now.state,
    ...(now.message ? { message: now.message } : {}),
    ...(peer.session.since !== undefined ? { since: peer.session.since } : {}),
    ...(peer.session.profile ? { profile: peer.session.profile } : {}),
  };
  return { peer, info, entries, end, ...(stop < total ? { nextSince: stop - 1 } : {}) };
}

export async function newPeerChat(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  request: {
    agent: ChatAgent;
    prompt: string;
    folder?: string;
    settings: { model?: string; effort?: string; mode?: string };
    attached?: CliAttached;
  },
): Promise<CliOutput> {
  if (flags.show !== undefined) throw new CliUsageError("--show is for this computer's tabs");
  const { workspaces } = await peerSessions(ctx, device);
  const workspace = pickPeerWorkspace(device, workspaces, flags.workspace as string | undefined);
  const { agent, prompt, folder, settings, attached } = request;
  if (attached) requirePeerCli(ctx, device);
  const from = await agentSenderOf(ctx);
  const profile = typeof flags.profile === "string" ? flags.profile.trim() : "";
  const { tabId, error } = await askDevice(ctx, device, "chat.new", {
    workspaceId: workspace.id,
    agent,
    ...(prompt !== "" && !attached ? { prompt } : {}),
    ...(settings.model ? { model: settings.model } : {}),
    ...(settings.effort ? { effort: settings.effort } : {}),
    ...(settings.mode ? { permissionMode: settings.mode } : {}),
    ...(profile ? { profile } : {}),
    ...(folder ? { folder } : {}),
    from,
  });
  const where = `${folder ?? workspace.path} on "${device.name}"`;
  const json = {
    tabId,
    workspaceId: workspace.id,
    device: deviceRef(device),
    agent,
    cwd: folder ?? workspace.path,
  };
  const prompted = prompt !== "" || attached !== undefined;
  const failed =
    error ??
    (attached
      ? await sendAttachedToPeer(ctx, device, workspace.id, tabId, prompt, attached)
      : undefined);
  if (failed !== undefined) {
    const failure =
      Object.keys(settings).length && error !== undefined
        ? "could not set it"
        : "could not submit its first prompt";
    const sent = prompted ? " The prompt was not sent." : "";
    return output(
      `Opened ${AGENT_NAMES[agent]} tab ${shortId(tabId)} in ${where}, but ${failure}: ${failed}.${sent}`,
      { ...json, error: failed },
      { exitCode: 1 },
    );
  }
  const text = !prompted
    ? `Opened ${AGENT_NAMES[agent]} tab ${shortId(tabId)} in ${where}.`
    : `Opened ${AGENT_NAMES[agent]} tab ${shortId(tabId)} in ${where} and sent it the prompt. To wait for it:\n` +
      `  nexus chat wait ${shortId(tabId)} --workspace ${shortId(workspace.id)} --device ${shortId(device.id)}`;
  return output(text, json);
}

export async function sendAttachedToPeer(
  ctx: CliContext,
  device: CliDevice,
  workspaceId: string,
  tabId: string,
  text: string,
  attached: CliAttached,
): Promise<string | undefined> {
  try {
    const ref = { workspaceId, tabId };
    const attachments = await peerAttachmentIds(ctx, device, ref, attached);
    await askDevice(ctx, device, "chat.send", {
      ...ref,
      text,
      from: await agentSenderOf(ctx),
      attachments,
    });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function interruptPeer(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  selector: string,
): Promise<CliOutput> {
  const peer = await resolvePeerTab(
    ctx,
    device,
    flags.workspace as string | undefined,
    selector,
    CHATS,
  );
  const from = await agentSenderOf(ctx);
  await askDevice(ctx, device, "chat.interrupt", { ...target(peer), from });
  return output(`Stopped the turn of ${named(peer)}.`, targetJson(peer));
}

export async function setPeerChat(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  selector: string,
  settingsOf: (agent: ChatAgent) => { model?: string; effort?: string; mode?: string },
): Promise<CliOutput> {
  const profile = typeof flags.profile === "string" ? flags.profile.trim() : undefined;
  if (flags.new === true && profile === undefined)
    throw new CliUsageError("--new goes with --profile");
  if (profile !== undefined) {
    if (!profile) throw new CliUsageError("--profile takes a profile's name");
    const target = await peerCliChat(ctx, device, flags, selector);
    if (Object.keys(settingsOf(agentOf(target.peer.session))).length)
      throw new CliUsageError("--profile goes alone; set the model, effort or mode after it");
    const result = await changePeerCli(ctx, device, "chat.profile", {
      ...target.ref,
      profile,
      fresh: flags.new === true,
    });
    return output(`${target.title} now uses profile "${result.to}".`, {
      ...target.json,
      ...result,
    });
  }
  const peer = await resolvePeerTab(
    ctx,
    device,
    flags.workspace as string | undefined,
    selector,
    CHATS,
  );
  const settings = settingsOf(agentOf(peer.session));
  const choicesOf = (s: Awaited<ReturnType<typeof askDevice<"chat.settings">>>) => ({
    agent: s.agent,
    model: s.model,
    effort: s.effort,
    mode: s.permissionMode,
    models: s.options.models.map((m) => ({ value: m.id, name: m.label })),
    efforts: s.options.efforts,
  });
  if (Object.keys(settings).length === 0) {
    const now = await askDevice(ctx, device, "chat.settings", target(peer));
    const choices = choicesOf(now);
    return output(choicesText({ title: `${peer.session.title} on "${device.name}"` }, choices), {
      ...targetJson(peer),
      ...choices,
    });
  }
  const from = await agentSenderOf(ctx);
  const set = await askDevice(ctx, device, "chat.configure", {
    ...target(peer),
    ...(settings.model ? { model: settings.model } : {}),
    ...(settings.effort ? { effort: settings.effort } : {}),
    ...(settings.mode ? { permissionMode: settings.mode } : {}),
    from,
  });
  const choices = choicesOf(set);
  const runs = [
    `model ${choices.model ?? "(its default)"}`,
    `effort ${choices.effort ?? "(the model's default)"}`,
    `mode ${choices.mode}`,
  ].join(", ");
  return output(`${named(peer)} now runs with ${runs}.`, { ...targetJson(peer), ...choices });
}

const USERS_TO_ANSWER = new Set(["AskUserQuestion", "ExitPlanMode"]);

export async function answerPeer(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  selector: string,
  decision: "allow" | "deny",
  message: string | undefined,
): Promise<CliOutput> {
  const peer = await resolvePeerTab(ctx, device, flags.workspace as string | undefined, selector);
  const { session } = peer;
  const from = await agentSenderOf(ctx);
  const done = (tool: string) =>
    output(`${decision === "allow" ? "Allowed" : "Denied"} ${tool} in ${named(peer)}.`, {
      ...targetJson(peer),
      decision,
      tool,
    });
  if (session.kind === "terminal") {
    if (message !== undefined) {
      throw new CliUsageError("--message goes to a Claude or Codex tab, not a terminal");
    }
    const requestId = session.waiting?.requestId;
    if (!requestId) throw new CliError(`${session.title} waits on no permission request`);
    await askDevice(ctx, device, "terminal.answer", {
      ...target(peer),
      requestId,
      decision,
      from,
    });
    return done(session.waiting?.text ?? "the tool");
  }
  const page = await askDevice(ctx, device, "chat.read", { ...target(peer), limit: 1 });
  const request = page.status.permissions[0];
  if (!request) throw new CliError(`${session.title} waits on no permission request`);
  if (USERS_TO_ANSWER.has(request.toolName)) {
    throw new CliError(
      `${session.title} asks the user ${request.toolName === "ExitPlanMode" ? "about a plan" : "a question"}; that is the user's to answer in the app`,
    );
  }
  await askDevice(ctx, device, "chat.answer", {
    ...target(peer),
    requestId: request.requestId,
    decision,
    ...(message ? { message } : {}),
    from,
  });
  return done(request.displayName ?? request.toolName);
}

export async function closePeerTab(
  ctx: CliContext,
  device: CliDevice,
  flags: ParsedArgs["flags"],
  selector: string,
): Promise<CliOutput> {
  const peer = await resolvePeerTab(ctx, device, flags.workspace as string | undefined, selector);
  const from = await agentSenderOf(ctx);
  if (peer.session.kind === "terminal") {
    await askDevice(ctx, device, "terminal.close", {
      ...target(peer),
      ...(flags.force === true ? { force: true } : {}),
      from,
    });
  } else {
    await askDevice(ctx, device, "chat.close", { ...target(peer), from });
  }
  return output(`Closed ${named(peer)}.`, targetJson(peer));
}
