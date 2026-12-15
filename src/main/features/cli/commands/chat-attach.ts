import path from "node:path";
import {
  ImageMediaTypeSchema,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_BYTES_CHUNK,
  MAX_UPLOAD_BYTES,
  type RpcParams,
} from "../../../../../packages/remote-protocol/src";
import { speaks } from "../../../../shared/remote/room";
import { looksLike } from "../../remote/attachments";
import { CliUsageError, type FlagSpec, type ParsedArgs } from "../args";
import { type CliContext, type CliDevice, CliError } from "../context";
import { callerPath } from "../paths";
import { askDevice, changePeerCli, deviceRef } from "../remote";

export interface CliFile {
  name: string;
  data: string;
}

export type CliImage = Pick<RpcParams<"chat.attach">, "mediaType" | "data">;

export interface CliAttached {
  files: CliFile[];
  images: CliImage[];
  imageName?: string;
}

export const ATTACH_FLAGS: Record<"file" | "image", FlagSpec> = {
  file: {
    type: "string",
    value: "PATH",
    repeat: true,
    description: "Attach a file; give it again for more",
  },
  image: { type: "string", value: "PATH", description: "Attach a PNG, JPEG, GIF or WebP image" },
};

export async function attachments(ctx: CliContext, given: readonly string[]): Promise<CliFile[]> {
  return Promise.all(
    given.map(async (file) => {
      const where = callerPath(ctx, file);
      const data = await ctx.services.readFile(ctx.caller.workspaceId, where);
      if (data === null) throw new CliError(`no file ${where}`);
      return { name: path.basename(where), data };
    }),
  );
}

export function filesFlag(flags: ParsedArgs["flags"]): string[] {
  const given = flags.file;
  if (given === undefined) return [];
  const files = (Array.isArray(given) ? given : [String(given)]).filter((f) => f.trim() !== "");
  if (files.length === 0) throw new CliUsageError("--file takes a path");
  return files;
}

export function imageFlag(flags: ParsedArgs["flags"]): string | undefined {
  return typeof flags.image === "string" ? flags.image : undefined;
}

export function attaches(flags: ParsedArgs["flags"]): boolean {
  return filesFlag(flags).length > 0 || imageFlag(flags) !== undefined;
}

export async function imageAttachment(ctx: CliContext, file: string): Promise<CliImage> {
  const [image] = await attachments(ctx, [file]);
  if (!image) throw new CliUsageError("--image takes a path");
  const bytes = Buffer.from(image.data, "base64");
  if (bytes.length > MAX_ATTACHMENT_BYTES)
    throw new CliUsageError(`the image exceeds ${MAX_ATTACHMENT_BYTES} bytes`);
  const mediaType = ImageMediaTypeSchema.options.find((type) => looksLike(type, bytes));
  if (!mediaType) throw new CliUsageError("--image needs a PNG, JPEG, GIF or WebP image");
  return { mediaType, data: image.data };
}

export async function attachedOf(
  ctx: CliContext,
  flags: ParsedArgs["flags"],
): Promise<CliAttached> {
  const imagePath = imageFlag(flags);
  const files = await attachments(ctx, filesFlag(flags));
  if (imagePath === undefined) return { files, images: [] };
  return {
    files,
    images: [await imageAttachment(ctx, imagePath)],
    imageName: path.basename(imagePath),
  };
}

export function attachedLabel({ files, imageName }: CliAttached): string {
  return [
    files.map((file) => `[${file.name}]`).join(" "),
    imageName === undefined ? "" : `[image: ${imageName}]`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const PEER_FILES_SCHEMA = "0.44.0";

export function checkPeerAttached(device: CliDevice, { files, images }: CliAttached): void {
  if (files.length > 0 && !speaks(device.schema, PEER_FILES_SCHEMA)) {
    throw new CliError(`Update NexusCode on "${device.name}" to send files there`, 3, {
      error: "older",
      device: deviceRef(device),
    });
  }
  if (files.length + images.length > MAX_ATTACHMENTS) {
    throw new CliUsageError(`another computer's tab takes at most ${MAX_ATTACHMENTS} attachments`);
  }
  for (const file of files) {
    const size = Buffer.from(file.data, "base64").length;
    if (size === 0) throw new CliUsageError(`${file.name} is empty`);
    if (size > MAX_UPLOAD_BYTES)
      throw new CliUsageError(`${file.name} exceeds ${MAX_UPLOAD_BYTES} bytes`);
  }
}

async function uploadToPeer(
  ctx: CliContext,
  device: CliDevice,
  ref: { workspaceId: string; tabId: string },
  file: CliFile,
): Promise<string> {
  const bytes = Buffer.from(file.data, "base64");
  const { uploadId } = await changePeerCli(ctx, device, "chat.upload.begin", {
    ...ref,
    name: file.name,
    size: bytes.length,
  });
  for (let offset = 0; offset < bytes.length; offset += MAX_BYTES_CHUNK) {
    await askDevice(
      ctx,
      device,
      "chat.upload.chunk",
      {
        uploadId,
        offset,
        data: bytes.subarray(offset, offset + MAX_BYTES_CHUNK).toString("base64"),
      },
      ctx.signal,
    );
  }
  const { attachmentId } = await askDevice(
    ctx,
    device,
    "chat.upload.end",
    { uploadId },
    ctx.signal,
  );
  return attachmentId;
}

export async function peerAttachmentIds(
  ctx: CliContext,
  device: CliDevice,
  ref: { workspaceId: string; tabId: string },
  attached: CliAttached,
): Promise<string[]> {
  checkPeerAttached(device, attached);
  const ids: string[] = [];
  for (const image of attached.images) {
    const { attachmentId } = await changePeerCli(ctx, device, "chat.attach", {
      ...ref,
      ...image,
    });
    ids.push(attachmentId);
  }
  for (const file of attached.files) ids.push(await uploadToPeer(ctx, device, ref, file));
  return ids;
}
