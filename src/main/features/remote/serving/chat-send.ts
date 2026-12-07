import {
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../../packages/remote-protocol/src";
import type { RelaySender } from "../../../../shared/chat/relay";
import { applyRemoteControl, remoteControlCommand } from "../../chat/remote-control";
import type { CliServices } from "../../cli/context";
import type { Attachments } from "../attachments";
import { MAX_MESSAGE_BYTES, RpcFailure } from "../room";
import type { Uploads } from "../uploads";
import {
  chatRunOf,
  ENVELOPE_BYTES,
  fitsAsResult,
  NO_RUN_SESSION,
  tabOf,
  unavailable,
} from "./common";

let lastWaitReceiptAt = Number.NEGATIVE_INFINITY;

export async function sendChat(
  services: CliServices,
  { workspaceId, tabId, text, attachments: ids = [], when, clientNonce }: RpcParams<"chat.send">,
  attached?: { device: string; attachments: Attachments },
  relay?: RelaySender,
): Promise<RpcResult<"chat.send">> {
  if (!text.trim() && ids.length === 0) {
    throw new RpcFailure(RpcErrorCode.InvalidParams, "a message needs text or an attachment");
  }
  if (ids.length > 0 && !attached) {
    throw new RpcFailure(RpcErrorCode.InvalidParams, "no attachments are kept here");
  }
  const tab = await tabOf(services, workspaceId, tabId, ["claude", "codex"]).catch(
    (error: unknown) => {
      if (error instanceof RpcFailure && error.code === RpcErrorCode.Unavailable) {
        throw new RpcFailure(error.code, error.message, { outcome: "rejected" });
      }
      throw error;
    },
  );
  if (relay && tab.type === "claude" && ids.length === 0 && remoteControlCommand(text)) {
    if (when === "after")
      throw new RpcFailure(
        RpcErrorCode.InvalidParams,
        "Remote Control is a setting change; omit --after",
      );
    const target = { workspaceId, tabId };
    return {
      remoteControl: await applyRemoteControl(services, target).catch(chatExecutionFailure),
    };
  }
  const held =
    attached && ids.length > 0
      ? attached.attachments.find(attached.device, workspaceId, tabId, ids)
      : [];
  const images = held.flatMap((h) =>
    h.kind === "image" ? [{ mediaType: h.mediaType, data: h.data }] : [],
  );
  const files = held.flatMap((h) => (h.kind === "file" ? [{ name: h.name, data: h.data }] : []));
  const now = services.clock.now();
  const at = relay?.waits ? Math.max(now, lastWaitReceiptAt + 0.001) : now;
  if (relay?.waits) lastWaitReceiptAt = at;
  const submission =
    !relay && attached && clientNonce
      ? { clientNonce, clientDeviceId: attached.device }
      : undefined;
  const { heldId, itemKey, rejected } = await services
    .ui("chat.send", {
      workspaceId,
      tabId,
      text,
      ...(relay ? { from: relay } : { user: true }),
      ...(images.length > 0 ? { images } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(when ? { when } : {}),
      ...(attached && (when === "after" || tab.type === "codex")
        ? { device: attached.device }
        : {}),
      ...(submission ? { submission } : {}),
      ...(relay?.waits ? { wait: { receiptAt: at } } : {}),
    })
    .catch((error: unknown) => {
      throw new RpcFailure(
        RpcErrorCode.Unavailable,
        error instanceof Error ? error.message : String(error),
        { outcome: "unknown" },
      );
    });
  if (rejected !== undefined) {
    throw new RpcFailure(RpcErrorCode.Unavailable, rejected, { outcome: "rejected" });
  }
  attached?.attachments.drop(ids);
  return {
    at,
    ...(heldId ? { heldId } : {}),
    ...(itemKey ? { itemKey } : {}),
    ...(submission ? { clientNonce: submission.clientNonce } : {}),
  };
}

export async function unqueueChat(
  services: CliServices,
  { workspaceId, tabId, id }: RpcParams<"chat.unqueue">,
): Promise<RpcResult<"chat.unqueue">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  return services.ui("chat.unqueue", { workspaceId, tabId, id }).catch(chatFailure);
}

export async function editHeldChat(
  services: CliServices,
  { workspaceId, tabId, id, text }: RpcParams<"chat.editHeld">,
  device?: string,
  from?: RelaySender,
): Promise<RpcResult<"chat.editHeld">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  await services
    .ui("chat.editHeld", {
      workspaceId,
      tabId,
      id,
      text,
      ...(device ? { device } : {}),
      ...(from ? { from } : {}),
    })
    .catch(chatFailure);
  return {};
}

export async function withdrawChat(
  services: CliServices,
  { workspaceId, tabId, itemKey }: RpcParams<"chat.withdraw">,
): Promise<RpcResult<"chat.withdraw">> {
  await tabOf(services, workspaceId, tabId, ["claude"]);
  return services.ui("chat.withdraw", { workspaceId, tabId, itemKey }).catch(chatFailure);
}

export async function hurryChat(
  services: CliServices,
  { workspaceId, tabId }: RpcParams<"chat.hurry">,
): Promise<RpcResult<"chat.hurry">> {
  await tabOf(services, workspaceId, tabId, ["claude"]);
  await services.ui("chat.hurry", { workspaceId, tabId }).catch(chatFailure);
  return {};
}

export const IMAGE_CHARS = MAX_MESSAGE_BYTES - ENVELOPE_BYTES - 256;

export async function chatImage(
  services: CliServices,
  { workspaceId, tabId, runId, ref, maxEdge, versioned, ifVersion }: RpcParams<"chat.image">,
): Promise<RpcResult<"chat.image">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  const run = runId !== undefined ? chatRunOf(services, workspaceId, tabId, runId) : undefined;
  const image = await services
    .ui("chat.image", {
      workspaceId,
      tabId,
      ...(runId !== undefined ? { runId } : {}),
      ref,
      maxChars: IMAGE_CHARS,
      ...(maxEdge !== undefined ? { maxEdge } : {}),
      ...(versioned ? { versioned } : {}),
      ...(ifVersion !== undefined ? { ifVersion } : {}),
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (run && NO_RUN_SESSION.test(message)) throw run.noSession();
      if (/no such image/.test(message)) throw new RpcFailure(RpcErrorCode.NotFound, message);
      return unavailable(error);
    });
  if (!fitsAsResult(image)) {
    throw new RpcFailure(RpcErrorCode.Unavailable, "the image would not go in a frame");
  }
  return image;
}

export async function attachToChat(
  services: CliServices,
  { workspaceId, tabId, mediaType, data }: RpcParams<"chat.attach">,
  device: string,
  attachments: Attachments,
): Promise<RpcResult<"chat.attach">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  return { attachmentId: attachments.take(device, workspaceId, tabId, { mediaType, data }) };
}

export async function beginUpload(
  services: CliServices,
  { workspaceId, tabId, name, size, mediaType }: RpcParams<"chat.upload.begin">,
  device: string,
  uploads: Uploads,
): Promise<RpcResult<"chat.upload.begin">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  return {
    uploadId: uploads.begin(device, workspaceId, tabId, {
      name,
      size,
      ...(mediaType ? { mediaType } : {}),
    }),
  };
}

export async function answerChat(
  services: CliServices,
  {
    workspaceId,
    tabId,
    requestId,
    decision,
    message,
    updatedInput,
    stop,
    always,
    planMode,
    from,
  }: RpcParams<"chat.answer">,
): Promise<RpcResult<"chat.answer">> {
  await tabOf(services, workspaceId, tabId, ["claude", "codex"]);
  await services
    .ui("chat.answer", {
      workspaceId,
      tabId,
      decision,
      expect: requestId,
      ...(from ? { byAgent: true } : {}),
      ...(message !== undefined ? { message } : {}),
      ...(updatedInput ? { updatedInput } : {}),
      ...(stop ? { stop } : {}),
      ...(decision === "allow" && always?.length ? { always } : {}),
      ...(decision === "allow" && planMode ? { planMode } : {}),
    })
    .catch((error: unknown) => {
      if (
        error instanceof Error &&
        error.message === "that request is for the user to answer in the app"
      )
        throw new RpcFailure(RpcErrorCode.Forbidden, error.message);
      return unavailable(error);
    });
  return {};
}

export function chatExecutionFailure(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "NexusCode's window did not answer" || message.endsWith(" got no answer")) {
    throw new RpcFailure(RpcErrorCode.Unavailable, `${message} in time`, { outcome: "unknown" });
  }
  return chatFailure(error);
}

export function chatFailure(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/^no (item|tool call|message|held message) /.test(message)) {
    throw new RpcFailure(RpcErrorCode.NotFound, message);
  }
  if (/^a message needs /.test(message)) throw new RpcFailure(RpcErrorCode.InvalidParams, message);
  return unavailable(error);
}
