import { AppErrorSchema, appErrorFailed } from "../../../shared/error/app-error";
import { TERMINAL_FLOW_CONTROL } from "../../../shared/pty/flow-control";
import type { ShellChoice } from "../../../shared/pty/shell";
import { ipcCallResult, ipcListen, unwrapIpcResult } from "../../ipc/client";
import { surfaceError } from "../error-surface/surface-error";
import type { PtyClient, PtyClientOptions, SpawnedSession, TerminalDimensions } from "./types";

const pendingAckBytesBySessionKey = new Map<string, number>();
const liveSessions = new Set<string>();
const cursorFollowingSessions = new Set<string>();
const spawnPromisesBySessionKey = new Map<string, Promise<SpawnedSession>>();
interface InputQueue {
  pending: string;
}
const queuedInputBySessionKey = new Map<string, InputQueue>();
const startupInputBySessionKey = new Map<string, StartupInput>();
const resizeWaitingForSpawn = new Map<string, TerminalDimensions>();
const textEncoder = new TextEncoder();

function sessionKey(workspaceId: string, tabId: string): string {
  return `${workspaceId}:${tabId}`;
}

function ackData(workspaceId: string, tabId: string, chunk: string): void {
  const key = sessionKey(workspaceId, tabId);
  const pending =
    (pendingAckBytesBySessionKey.get(key) ?? 0) + textEncoder.encode(chunk).byteLength;
  if (pending < TERMINAL_FLOW_CONTROL.ACK_SIZE) {
    pendingAckBytesBySessionKey.set(key, pending);
    return;
  }

  pendingAckBytesBySessionKey.set(key, 0);
  void ipcCallResult("pty", "ack", { workspaceId, tabId, bytesConsumed: pending });
}

export function spawnSession(
  workspaceId: string,
  tabId: string,
  cwd: string,
  { cols, rows }: TerminalDimensions,
  shell?: ShellChoice,
  profile?: string,
): Promise<SpawnedSession | null> {
  const key = sessionKey(workspaceId, tabId);
  if (liveSessions.has(key)) return Promise.resolve(null);

  const existing = spawnPromisesBySessionKey.get(key);
  if (existing) return existing;

  const promise = ipcCallResult("pty", "spawn", {
    workspaceId,
    tabId,
    cwd,
    cols,
    rows,
    ...(shell !== undefined ? { shell } : {}),
    ...(profile !== undefined ? { profile } : {}),
    ...(startupInputBySessionKey.has(key) ? { env: STARTUP_INPUT_ENV } : {}),
  })
    .then((ipcRes) => {
      const result = unwrapIpcResult(ipcRes);
      if (spawnPromisesBySessionKey.get(key) === promise) {
        spawnPromisesBySessionKey.delete(key);
        liveSessions.add(key);
        if (result.followsCursor) cursorFollowingSessions.add(key);
        else cursorFollowingSessions.delete(key);
        noteStartupSpawn(key, workspaceId, tabId, result.shellPath);
      }
      return result;
    })
    .catch((error: unknown) => {
      if (spawnPromisesBySessionKey.get(key) === promise) {
        spawnPromisesBySessionKey.delete(key);
        liveSessions.delete(key);
        dropStartupInput(key);
      }
      throw error;
    });

  spawnPromisesBySessionKey.set(key, promise);
  return promise;
}

export function sessionFollowsCursor(workspaceId: string, tabId: string): boolean {
  return cursorFollowingSessions.has(sessionKey(workspaceId, tabId));
}

export function writeSession(workspaceId: string, tabId: string, data: string): void {
  const key = sessionKey(workspaceId, tabId);
  const queued = queuedInputBySessionKey.get(key);
  if (queued) {
    queued.pending += data;
    return;
  }
  const queue = { pending: "" };
  queuedInputBySessionKey.set(key, queue);
  void sendInput(key, queue, workspaceId, tabId, data);
}

async function sendInput(
  key: string,
  queue: InputQueue,
  workspaceId: string,
  tabId: string,
  data: string,
): Promise<void> {
  let next = data;
  try {
    const starting = spawnPromisesBySessionKey.get(key);
    if (starting) {
      await starting.catch(() => {});
      if (queuedInputBySessionKey.get(key) !== queue || !liveSessions.has(key)) return;
    }
    while (next.length > 0) {
      const result = await ipcCallResult("pty", "write", { workspaceId, tabId, data: next });
      if (queuedInputBySessionKey.get(key) !== queue) return;
      if (!result.ok) {
        if (result.kind === "cancelled") return;
        const error = AppErrorSchema.safeParse(result);
        surfaceError(
          error.success
            ? error.data
            : appErrorFailed(result.message, {
                code: "terminal-input-failed",
              }),
          { surface: "toast" },
        );
        return;
      }
      next = queue.pending;
      queue.pending = "";
    }
  } catch (error) {
    if (queuedInputBySessionKey.get(key) === queue) {
      surfaceError(appErrorFailed(String(error), { code: "terminal-input-failed" }), {
        surface: "toast",
      });
    }
  } finally {
    if (queuedInputBySessionKey.get(key) === queue) queuedInputBySessionKey.delete(key);
  }
}

interface StartupInput {
  readonly build: (shellPath: string | undefined) => string;
  quiet: boolean;
  atPrompt: boolean;
  seen: string;
  quietTimer?: ReturnType<typeof setTimeout>;
  maxWaitTimer?: ReturnType<typeof setTimeout>;
  write?: (overdue: boolean) => void;
}

export const STARTUP_INPUT_ENV: Readonly<Record<string, string>> = { DISABLE_AUTO_UPDATE: "true" };
export const STARTUP_INPUT_QUIET_MS = 300;
export const STARTUP_INPUT_MAX_WAIT_MS = 5000;
export const STARTUP_INPUT_PROMPT_WAIT_MS = 60_000;

const LINE_EDITOR_ON = "\x1b[?2004h";
const LINE_EDITOR_SHELL = /(^|[\\/])(zsh|fish)(\.exe)?$/i;

export function queueStartupInput(
  workspaceId: string,
  tabId: string,
  build: (shellPath: string | undefined) => string,
): void {
  const key = sessionKey(workspaceId, tabId);
  dropStartupInput(key);
  startupInputBySessionKey.set(key, { build, quiet: false, atPrompt: false, seen: "" });
}

function noteStartupSpawn(
  key: string,
  workspaceId: string,
  tabId: string,
  shellPath: string | undefined,
): void {
  const pending = startupInputBySessionKey.get(key);
  if (!pending) return;
  const showsPrompt = shellPath !== undefined && LINE_EDITOR_SHELL.test(shellPath);
  pending.write = (overdue) => {
    if (!overdue && !(pending.quiet && (pending.atPrompt || !showsPrompt))) return;
    dropStartupInput(key);
    writeSession(workspaceId, tabId, pending.build(shellPath));
  };
  pending.maxWaitTimer = setTimeout(
    () => pending.write?.(true),
    showsPrompt ? STARTUP_INPUT_PROMPT_WAIT_MS : STARTUP_INPUT_MAX_WAIT_MS,
  );
  pending.write(false);
}

function noteStartupOutput(key: string, chunk: string): void {
  const pending = startupInputBySessionKey.get(key);
  if (!pending) return;
  const seen = pending.seen + chunk;
  if (seen.includes(LINE_EDITOR_ON)) pending.atPrompt = true;
  pending.seen = seen.slice(-(LINE_EDITOR_ON.length - 1));
  pending.quiet = false;
  clearTimeout(pending.quietTimer);
  pending.quietTimer = setTimeout(() => {
    pending.quiet = true;
    pending.write?.(false);
  }, STARTUP_INPUT_QUIET_MS);
}

function dropStartupInput(key: string): void {
  const pending = startupInputBySessionKey.get(key);
  if (!pending) return;
  clearTimeout(pending.quietTimer);
  clearTimeout(pending.maxWaitTimer);
  startupInputBySessionKey.delete(key);
}

export function resizeSession(
  workspaceId: string,
  tabId: string,
  dimensions: TerminalDimensions,
): void {
  const key = sessionKey(workspaceId, tabId);
  const starting = spawnPromisesBySessionKey.get(key);
  if (!starting) {
    void ipcCallResult("pty", "resize", { workspaceId, tabId, ...dimensions });
    return;
  }
  const waiting = resizeWaitingForSpawn.has(key);
  resizeWaitingForSpawn.set(key, dimensions);
  if (waiting) return;
  const send = () => {
    const latest = resizeWaitingForSpawn.get(key);
    resizeWaitingForSpawn.delete(key);
    if (latest && liveSessions.has(key)) {
      void ipcCallResult("pty", "resize", { workspaceId, tabId, ...latest });
    }
  };
  void starting.then(send, send);
}

export function killSession(workspaceId: string, tabId: string): void {
  forgetSession(workspaceId, tabId);
  void ipcCallResult("pty", "kill", { workspaceId, tabId });
}

export function forgetSession(workspaceId: string, tabId: string): void {
  const key = sessionKey(workspaceId, tabId);
  liveSessions.delete(key);
  cursorFollowingSessions.delete(key);
  spawnPromisesBySessionKey.delete(key);
  pendingAckBytesBySessionKey.delete(key);
  queuedInputBySessionKey.delete(key);
  resizeWaitingForSpawn.delete(key);
  dropStartupInput(key);
}

export function createPtyClient({
  workspaceId,
  tabId,
  cwd,
  shell,
  profile,
  onData,
  onExit,
}: PtyClientOptions): PtyClient {
  let size: TerminalDimensions | null = null;
  const unlistenData = ipcListen("pty", "data", (args) => {
    if (args.workspaceId !== workspaceId || args.tabId !== tabId) return;
    if (args.replaySize) size = args.replaySize;
    onData(
      args.chunk,
      args.replay ? { size: args.replaySize, end: args.replayEnd === true } : null,
    );
    ackData(workspaceId, tabId, args.chunk);
    if (args.replay !== true) noteStartupOutput(sessionKey(workspaceId, tabId), args.chunk);
  });

  const unlistenExit = ipcListen("pty", "exit", (args) => {
    if (args.workspaceId !== workspaceId || args.tabId !== tabId) return;
    forgetSession(workspaceId, tabId);
    onExit({ code: args.code });
  });

  const unlistenRestored = ipcListen("pty", "restored", (args) => {
    if (args.workspaceId !== workspaceId || args.tabId !== tabId) return;
    if (size) resizeSession(workspaceId, tabId, size);
  });

  return {
    spawn: (dimensions) => {
      size = dimensions;
      return spawnSession(workspaceId, tabId, cwd, dimensions, shell, profile);
    },
    write: (data) => writeSession(workspaceId, tabId, data),
    resize: (dimensions) => {
      size = dimensions;
      resizeSession(workspaceId, tabId, dimensions);
    },
    dispose() {
      unlistenRestored();
      unlistenData();
      unlistenExit();
    },
  };
}
