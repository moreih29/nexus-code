import { createHash, randomUUID } from "node:crypto";
import { lstat, open, rename, statfs, unlink } from "node:fs/promises";
import path from "node:path";
import {
  MAX_BYTES_CHUNK,
  RpcErrorCode,
  type RpcParams,
  type RpcResult,
} from "../../../../packages/remote-protocol/src";
import { readFileChunk, writeFileChunk } from "./file-io";
import {
  type Authorize,
  BASE64,
  type Begin,
  busy,
  cover,
  type Destination,
  existingFile,
  fileError,
  forbidden,
  invalid,
  locate,
  log,
  MAX_ACTIVE_CHUNKS,
  MAX_IDLE_MS,
  MAX_PER_DEVICE,
  MAX_UPLOADS,
  optionalStat,
  removeStaleUploads,
  type ScheduleExpiry,
  type Scope,
  sameFile,
  scheduleExpiry,
  type Upload,
  type UploadRef,
  type UploadResult,
} from "./file-writes-support";
import { RpcFailure } from "./room";

export class FileWrites {
  private readonly uploads = new Map<string, Upload>();

  constructor(private readonly schedule: ScheduleExpiry = scheduleExpiry) {}

  async begin(
    device: string,
    root: string,
    request: Begin,
    authorize: Authorize,
    agent?: Upload["agent"],
  ): Promise<RpcResult<"files.write.begin">> {
    authorize();
    if (
      this.uploads.size >= MAX_UPLOADS ||
      [...this.uploads.values()].filter((upload) => upload.device === device).length >=
        MAX_PER_DEVICE
    ) {
      throw busy();
    }
    const uploadId = randomUUID();
    const upload: Upload = {
      device,
      request,
      root,
      authorize,
      controller: new AbortController(),
      work: new Set(),
      ranges: [],
      sealed: false,
      started: false,
      reserved: 0,
      agent,
    };
    this.uploads.set(uploadId, upload);
    this.touch(uploadId, upload);
    try {
      await this.work(upload, async () => {
        if (agent) {
          authorize(agent.path);
          await agent.writer.begin(uploadId, agent.path, request.size);
          upload.controller.signal.throwIfAborted();
          return;
        }
        const destination = await locate(root, request);
        const checkDestination = async () => {
          await this.verifyParent(root, request, destination);
          upload.controller.signal.throwIfAborted();
          authorize(destination.path);
        };
        await existingFile(destination.path);
        await checkDestination();
        await removeStaleUploads(destination, checkDestination);
        const space = await statfs(destination.parent, { bigint: true });
        const reserved = [...this.uploads.values()]
          .filter((other) => other.destination?.parentInfo.dev === destination.parentInfo.dev)
          .reduce((sum, other) => sum + other.reserved, 0);
        if (BigInt(request.size + reserved) > space.bavail * space.bsize) {
          throw new RpcFailure(
            RpcErrorCode.Unavailable,
            "the destination has insufficient disk space",
          );
        }
        upload.destination = destination;
        upload.reserved = request.size;
        await checkDestination();
        const temporary = path.join(destination.parent, `.nexus-push-${uploadId}.tmp`);
        upload.file = await open(temporary, "wx+", 0o600);
        upload.temporary = temporary;
        upload.fileInfo = await upload.file.stat();
        await this.verifyParent(root, request, destination);
        upload.controller.signal.throwIfAborted();
      });
      upload.started = true;
      return { uploadId };
    } catch (error) {
      await this.discard(uploadId, upload);
      return fileError(error);
    }
  }

  async chunk(device: string, request: RpcParams<"files.write.chunk">): Promise<void> {
    const upload = this.mine(device, request);
    if (upload.sealed || !upload.started) throw invalid("the upload is not accepting pieces");
    if (upload.work.size >= MAX_ACTIVE_CHUNKS) throw busy();
    if (!BASE64.test(request.data)) throw invalid("the piece is not base64");
    const bytes = Buffer.from(request.data, "base64");
    if (
      bytes.length === 0 ||
      bytes.length > MAX_BYTES_CHUNK ||
      bytes.toString("base64") !== request.data
    ) {
      throw invalid("the piece has an invalid length or encoding");
    }
    const end = request.offset + bytes.length;
    if (end > upload.request.size) throw invalid("the piece exceeds the declared file size");
    cover(upload.ranges, request.offset, end);
    this.touch(request.uploadId, upload);
    try {
      await this.work(upload, async () => {
        if (upload.agent) {
          await upload.agent.writer.chunk(request.uploadId, request.offset, request.data);
        } else {
          if (!upload.file) throw invalid("the upload has not started");
          await writeFileChunk(upload.file, bytes, request.offset);
          upload.reserved -= bytes.length;
        }
      });
    } catch (error) {
      await this.discard(request.uploadId, upload);
      return fileError(error);
    }
  }

  async end(device: string, request: RpcParams<"files.write.end">): Promise<UploadResult> {
    const upload = this.mine(device, request);
    const { agent } = upload;
    if (upload.sealed || upload.work.size > 0) throw busy();
    if (!upload.started) throw invalid("the upload has not started");
    upload.sealed = true;
    upload.cancelExpiry?.();
    const signal = upload.controller.signal;
    try {
      return await this.work(upload, async () => {
        const size = upload.request.size;
        if (
          size !== 0 &&
          (upload.ranges.length !== 1 ||
            upload.ranges[0]?.[0] !== 0 ||
            upload.ranges[0][1] !== size)
        ) {
          throw invalid("the upload did not receive all the declared bytes");
        }
        let destination: string;
        if (agent) {
          await agent.writer.verify(request.uploadId, request.sha256, size);
          signal.throwIfAborted();
          upload.authorize(agent.path);
          await agent.writer.commit(request.uploadId);
          delete upload.agent;
          destination = agent.path;
        } else {
          destination = await this.commitLocal(upload, request.sha256);
        }
        const result = { path: destination, size, sha256: request.sha256 };
        log.info(
          `Received remote file ${JSON.stringify({ device, from: upload.request.from, ...result })}`,
        );
        return result;
      });
    } catch (error) {
      return fileError(error);
    } finally {
      await this.discard(request.uploadId, upload);
    }
  }

  private async commitLocal(upload: Upload, sha256: string): Promise<string> {
    const { file, destination, temporary, fileInfo } = upload;
    if (!file || !destination || !temporary || !fileInfo)
      throw invalid("the upload has not started");
    const { size } = upload.request;
    if ((await file.stat()).size !== size) {
      throw invalid("the upload did not receive all the declared bytes");
    }
    const signal = upload.controller.signal;
    const hash = createHash("sha256");
    for (let offset = 0; offset < size; offset += MAX_BYTES_CHUNK) {
      signal.throwIfAborted();
      hash.update(await readFileChunk(file, offset, Math.min(MAX_BYTES_CHUNK, size - offset)));
    }
    if (hash.digest("hex") !== sha256) throw invalid("the upload's SHA-256 did not match");
    await this.verifyParent(upload.root, upload.request, destination);
    const current = await existingFile(destination.path);
    if (process.platform !== "win32") {
      const mode = current ? current.mode & 0o7777 : 0o666 & ~process.umask();
      await file.chmod(mode);
    }
    await file.close();
    delete upload.file;
    await this.verifyParent(upload.root, upload.request, destination);
    if (!sameFile(fileInfo, await lstat(temporary))) {
      throw forbidden("the temporary file changed during the upload");
    }
    signal.throwIfAborted();
    upload.authorize(destination.path);
    await rename(temporary, destination.path);
    delete upload.temporary;
    return destination.path;
  }

  async abort(device: string, request: UploadRef): Promise<void> {
    const upload = this.uploads.get(request.uploadId);
    if (upload?.device !== device) return;
    this.checkScope(upload, request);
    await this.discard(request.uploadId, upload);
  }

  async drop(device?: string): Promise<void> {
    await Promise.all(
      [...this.uploads]
        .filter(([, upload]) => device === undefined || upload.device === device)
        .map(([id, upload]) => this.discard(id, upload)),
    );
  }

  private mine(device: string, request: UploadRef): Upload {
    const upload = this.uploads.get(request.uploadId);
    if (!upload || upload.device !== device || upload.controller.signal.aborted) {
      throw new RpcFailure(RpcErrorCode.NotFound, "no such pending file upload");
    }
    this.checkScope(upload, request);
    upload.authorize();
    return upload;
  }

  private checkScope(upload: Upload, request: UploadRef): void {
    if (request.anywhere && !upload.request.anywhere)
      throw forbidden("the upload's scope cannot change");
  }

  private async verifyParent(root: string, request: Scope, expected: Destination): Promise<void> {
    const current = await locate(root, request);
    if (current.path !== expected.path || !sameFile(current.parentInfo, expected.parentInfo)) {
      throw forbidden("the destination folder changed during the upload");
    }
  }

  private async work<T>(upload: Upload, operation: () => Promise<T>): Promise<T> {
    const pending = operation();
    upload.work.add(pending);
    try {
      return await pending;
    } finally {
      upload.work.delete(pending);
    }
  }

  private touch(id: string, upload: Upload): void {
    upload.cancelExpiry?.();
    upload.cancelExpiry = this.schedule(() => this.discard(id, upload), MAX_IDLE_MS);
  }

  private discard(id: string, upload: Upload): Promise<void> {
    if (upload.cleanup) return upload.cleanup;
    upload.controller.abort(new RpcFailure(RpcErrorCode.Unavailable, "the upload was cancelled"));
    upload.cancelExpiry?.();
    upload.cleanup = (async () => {
      try {
        if (upload.started && upload.agent) {
          const [abort] = await Promise.allSettled([
            upload.agent.writer.abort(id),
            Promise.allSettled(upload.work),
          ]);
          if (abort.status === "rejected") throw abort.reason;
        } else {
          await Promise.allSettled(upload.work);
          await upload.agent?.writer.abort(id);
        }
        try {
          await upload.file?.close();
        } finally {
          if (upload.temporary) {
            const current = await optionalStat(upload.temporary);
            if (current && (!upload.fileInfo || sameFile(upload.fileInfo, current))) {
              await unlink(upload.temporary);
            }
          }
        }
      } catch (error) {
        log.warn(
          `Could not clean up remote file upload ${id} from ${upload.device}: ${String(error)}`,
        );
      } finally {
        this.uploads.delete(id);
      }
    })();
    return upload.cleanup;
  }
}
