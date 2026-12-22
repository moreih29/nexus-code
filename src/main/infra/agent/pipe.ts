import { AGENT_PROTOCOL_VERSION } from "../../../shared/agent/envelope";
import { PendingRequestMap } from "../../../shared/ipc/pending-request-map";
import { redactLogSecrets } from "../../../shared/log/redact-secrets";
import { timed } from "../busy-notes";
import { heartbeatHistogramLine } from "./heartbeat-histogram";
import {
  createLineSplitter,
  errorFromServerFrame,
  getMalformedStdoutLogger,
  logMalformedStdoutLine,
  parseFrame,
  protocolMajorMatches,
} from "./pipe-frames";
import {
  ABANDONED_REQUEST_IDS_MAX,
  AGENT_HEARTBEAT_EVENT,
  AgentLineTooLongError,
  agentLogMessage,
  createDisposedError,
  createSshError,
  DEFAULT_REQUEST_TIMEOUT_MS,
  getAgentLogger,
  isAgentLogRecord,
  KEEPALIVE_PING_SLOTS,
  type NdjsonCallOptions,
  type NdjsonEventCallback,
  type NdjsonPipe,
  type NdjsonPipeDependencies,
  type ParsedFrame,
  type SshError,
  STDOUT_BACKPRESSURE_HWM,
  STDOUT_BACKPRESSURE_LWM,
  slogLevelToFacade,
} from "./pipe-support";

export function createNdjsonPipe(deps: NdjsonPipeDependencies): NdjsonPipe {
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const expectedProtocolMajor = deps.expectedProtocolMajor ?? AGENT_PROTOCOL_VERSION;
  const pendingRequests = new PendingRequestMap<string, unknown>();
  const activeRequestIds = new Set<string>();
  const abandonedRequestIds = new Set<string>();
  const listeners = new Map<string, Set<NdjsonEventCallback>>();
  const onLineTooLong = () =>
    selfFail(createSshError("server.protocol-error", new AgentLineTooLongError()));
  const stdoutLines = createLineSplitter(handleTimedLine, onLineTooLong, {
    hwm: STDOUT_BACKPRESSURE_HWM,
    lwm: STDOUT_BACKPRESSURE_LWM,
    pause: () => deps.stdout.pause(),
    resume: () => deps.stdout.resume(),
  });
  const stderrLines = createLineSplitter(handleStderrLine, onLineTooLong);

  const STDERR_TAIL_MAX_LINES = 20;
  const STDERR_TAIL_MAX_LINE_CHARS = 200;
  const recentStderr: string[] = [];
  let deferredSpawnFailure: string | null = null;

  let nextRequestId = 1;
  let disposed = false;
  let terminalError: Error | null = null;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  let readySettled = false;
  let readyReceived = false;
  let readyTimer: NodeJS.Timeout | undefined;

  let capabilityMethods: readonly string[] | undefined;
  let capabilityHeartbeatIntervalMs: number | undefined;
  let capabilityAgentEpoch: number | undefined;

  let lastHeartbeatAt = 0;
  let heartbeatWarned = false;
  let heartbeatWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  let isDegraded = false;

  const HISTOGRAM_BUCKETS = 11;
  const heartbeatHistogram = new Array<number>(HISTOGRAM_BUCKETS).fill(0);
  let histogramIntervalMs = 0;
  let histogramLogTimer: ReturnType<typeof setInterval> | null = null;

  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = () => {
      if (readySettled) return;
      readySettled = true;
      readyReceived = true;
      clearTimeout(readyTimer);
      resolve();
    };
    rejectReady = (error) => {
      if (readySettled) return;
      readySettled = true;
      clearTimeout(readyTimer);
      reject(error);
    };
  });
  ready.catch(() => {});

  function stopHeartbeatTimers(): void {
    if (heartbeatWatchdogTimer !== null) {
      clearInterval(heartbeatWatchdogTimer);
      heartbeatWatchdogTimer = null;
    }
    if (histogramLogTimer !== null) {
      clearInterval(histogramLogTimer);
      histogramLogTimer = null;
    }
  }

  function clearHeartbeatWatchdog(): void {
    stopHeartbeatTimers();
    lastHeartbeatAt = 0;
    heartbeatWarned = false;
    isDegraded = false;
  }

  function clearKeepalive(): void {
    if (keepaliveTimer !== null) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  }

  function rejectPendingRequests(error: Error): void {
    for (const requestId of Array.from(activeRequestIds)) {
      pendingRequests.reject(requestId, error);
    }
    activeRequestIds.clear();
  }

  function selfFail(error: SshError): void {
    if (disposed || terminalError) return;
    terminalError = error;
    clearHeartbeatWatchdog();
    clearKeepalive();
    rejectReady(error);
    rejectPendingRequests(error);
    deps.onTerminalError(error, readyReceived);
  }

  function handleTimedLine(line: string): void {
    timed(
      () => `agent message of ${Math.round(line.length / 1024)} KB`,
      () => handleStdoutLine(line),
    );
  }

  function handleStdoutLine(line: string): void {
    if (disposed || terminalError || line.length === 0) return;

    let frame: ParsedFrame;
    try {
      frame = parseFrame(line);
    } catch (error) {
      logMalformedStdoutLine(line, readySettled, error);
      selfFail(createSshError("server.protocol-error", error));
      return;
    }

    if (frame.kind === "ready") {
      if (!protocolMajorMatches(frame.protocolVersion, expectedProtocolMajor)) {
        selfFail(createSshError("server.protocol-version-mismatch"));
        return;
      }
      if (frame.methods !== undefined) {
        capabilityMethods = frame.methods;
      }
      if (frame.heartbeatIntervalMs !== undefined) {
        capabilityHeartbeatIntervalMs = frame.heartbeatIntervalMs;
      }
      if (frame.agentEpoch !== undefined) {
        capabilityAgentEpoch = frame.agentEpoch;
      }
      stopHeartbeatTimers();
      if (frame.heartbeatIntervalMs !== undefined && frame.heartbeatIntervalMs > 0) {
        const intervalMs = frame.heartbeatIntervalMs;
        const degradedThresholdMs = intervalMs * 1;
        const watchdogIntervalMs = intervalMs * 3;
        lastHeartbeatAt = Date.now();
        const timer = setInterval(() => {
          if (disposed || terminalError) return;
          const elapsed = Date.now() - lastHeartbeatAt;
          if (elapsed >= degradedThresholdMs && !isDegraded) {
            isDegraded = true;
            deps.onDegraded?.();
          }
          if (elapsed >= watchdogIntervalMs) {
            if (!heartbeatWarned) {
              heartbeatWarned = true;
              getMalformedStdoutLogger().warn(
                `heartbeat watchdog: no heartbeat received for >${watchdogIntervalMs}ms (interval=${intervalMs}ms, 3-miss policy)`,
              );
            }
          }
        }, degradedThresholdMs);
        if (typeof (timer as NodeJS.Timeout).unref === "function") {
          (timer as NodeJS.Timeout).unref();
        }
        heartbeatWatchdogTimer = timer;

        histogramIntervalMs = intervalMs;
        const logTimer = setInterval(() => {
          if (disposed || terminalError) return;
          const line = heartbeatHistogramLine(intervalMs, heartbeatHistogram);
          if (line !== null) getMalformedStdoutLogger().info(line);
          heartbeatHistogram.fill(0);
        }, 60_000);
        if (typeof (logTimer as NodeJS.Timeout).unref === "function") {
          (logTimer as NodeJS.Timeout).unref();
        }
        histogramLogTimer = logTimer;
      }

      if (frame.idleWatchdogMs !== undefined && frame.idleWatchdogMs > 0) {
        const pingIntervalMs = Math.max(1, Math.floor(frame.idleWatchdogMs / KEEPALIVE_PING_SLOTS));
        const ping = setInterval(() => {
          if (disposed || terminalError) return;
          pipe.fire("ping");
        }, pingIntervalMs);
        if (typeof (ping as NodeJS.Timeout).unref === "function") {
          (ping as NodeJS.Timeout).unref();
        }
        keepaliveTimer = ping;
      }
      resolveReady();
      return;
    }

    resolveReady();
    if (frame.kind === "response") {
      if (!activeRequestIds.has(frame.id)) {
        if (!abandonedRequestIds.delete(frame.id)) {
          selfFail(createSshError("server.protocol-error"));
        }
        return;
      }
      pendingRequests.resolve(frame.id, frame.result);
      return;
    }

    if (frame.kind === "error-response") {
      if (!activeRequestIds.has(frame.id)) {
        if (!abandonedRequestIds.delete(frame.id)) {
          selfFail(createSshError("server.protocol-error"));
        }
        return;
      }
      pendingRequests.reject(frame.id, errorFromServerFrame(frame.error));
      return;
    }

    if (frame.event === AGENT_HEARTBEAT_EVENT) {
      const now = Date.now();
      const elapsed = lastHeartbeatAt > 0 ? now - lastHeartbeatAt : 0;
      lastHeartbeatAt = now;
      heartbeatWarned = false;
      if (histogramIntervalMs > 0 && elapsed > 0) {
        const bucketIndex = Math.min(
          Math.floor(elapsed / histogramIntervalMs),
          HISTOGRAM_BUCKETS - 1,
        );
        heartbeatHistogram[bucketIndex] = (heartbeatHistogram[bucketIndex] ?? 0) + 1;
      }
      if (isDegraded) {
        isDegraded = false;
        deps.onDegradedRecovered?.();
      }
    }
    emitEvent(frame.event, frame.payload);
  }

  function handleStderrLine(line: string): void {
    if (disposed || terminalError || line.length === 0) return;

    if (line.charCodeAt(0) === 0x7b) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {}
      if (isAgentLogRecord(parsed)) {
        const log = getAgentLogger();
        const level = slogLevelToFacade(parsed.level);
        const meta =
          parsed.correlationId !== undefined ? { correlationId: parsed.correlationId } : undefined;
        log[level](agentLogMessage(parsed), meta);
        return;
      }
    }

    recordStderr(line);

    if (readySettled) return;

    const code = deps.classifyStderr(line);
    if (code === "server.spawn-failed") {
      deferredSpawnFailure = line;
      return;
    }
    if (code) {
      selfFail(createSshError(code, line));
    }
  }

  function recordStderr(line: string): void {
    recentStderr.push(redactLogSecrets(line).slice(0, STDERR_TAIL_MAX_LINE_CHARS));
    if (recentStderr.length > STDERR_TAIL_MAX_LINES) {
      recentStderr.shift();
    }
  }

  function emitEvent(event: string, payload: unknown): void {
    const callbacks = listeners.get(event);
    if (!callbacks) return;
    for (const callback of Array.from(callbacks)) {
      try {
        callback(payload);
      } catch (error) {
        getAgentLogger().error(
          `agent event listener for ${event} threw: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
        );
      }
    }
  }

  deps.stdout.on("data", (chunk: Buffer) => {
    stdoutLines.push(chunk);
  });

  deps.stderr.on("data", (chunk: Buffer) => {
    stderrLines.push(chunk);
  });

  const pipe: NdjsonPipe = {
    ready,
    get methods(): readonly string[] | undefined {
      return capabilityMethods;
    },
    get heartbeatIntervalMs(): number | undefined {
      return capabilityHeartbeatIntervalMs;
    },
    get agentEpoch(): number | undefined {
      return capabilityAgentEpoch;
    },
    call<TResult = unknown>(
      method: string,
      params?: unknown,
      options: NdjsonCallOptions = {},
    ): Promise<TResult> {
      const { correlationId } = options;
      const timeoutMs = options.timeoutMs ?? requestTimeoutMs;
      if (disposed) {
        return Promise.reject(createDisposedError());
      }
      if (terminalError) {
        return Promise.reject(terminalError);
      }

      const requestId = `r-${nextRequestId++}`;
      const frame: Record<string, unknown> = { id: requestId, method, params };
      if (correlationId !== undefined) {
        frame.correlationId = correlationId;
      }
      let line: string;
      try {
        line = `${JSON.stringify(frame)}\n`;
      } catch (error) {
        return Promise.reject(createSshError("server.protocol-error", error));
      }

      activeRequestIds.add(requestId);
      const promise = pendingRequests
        .register({
          key: requestId,
          timeoutMs,
          onTimeout: () => {
            abandonedRequestIds.add(requestId);
            if (abandonedRequestIds.size > ABANDONED_REQUEST_IDS_MAX) {
              const oldest = abandonedRequestIds.values().next().value;
              if (oldest !== undefined) abandonedRequestIds.delete(oldest);
            }
            return createSshError(
              "transport.timeout",
              new Error(`${method} timed out after ${timeoutMs}ms`),
            );
          },
        })
        .finally(() => {
          activeRequestIds.delete(requestId);
        }) as Promise<TResult>;

      if (!deps.stdin.writable || deps.stdin.destroyed) {
        pendingRequests.reject(requestId, createSshError("transport.unknown"));
        return promise;
      }

      deps.stdin.write(line, (error) => {
        if (error) {
          pendingRequests.reject(requestId, createSshError("transport.unknown", error));
        }
      });

      return promise;
    },
    fire(method: string, params?: unknown): void {
      if (disposed || terminalError) return;
      this.call(method, params).catch(() => {});
    },
    on(event: string, callback: NdjsonEventCallback): () => void {
      let callbacks = listeners.get(event);
      if (!callbacks) {
        callbacks = new Set<NdjsonEventCallback>();
        listeners.set(event, callbacks);
      }
      callbacks.add(callback);
      return () => {
        const current = listeners.get(event);
        if (!current) return;
        current.delete(callback);
        if (current.size === 0) {
          listeners.delete(event);
        }
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      clearHeartbeatWatchdog();
      clearKeepalive();
      const error = createDisposedError();
      rejectReady(error);
      rejectPendingRequests(error);
      listeners.clear();
    },
    fail(error: Error): void {
      if (terminalError) return;
      terminalError = error;
      clearHeartbeatWatchdog();
      clearKeepalive();
      rejectReady(error);
      rejectPendingRequests(error);
    },
    notifyClose(): { wasReady: boolean; stderrTail: string } {
      stdoutLines.flush();
      stderrLines.flush();
      const wasReady = readyReceived;
      if (!readySettled && deferredSpawnFailure !== null) {
        selfFail(createSshError("server.spawn-failed", deferredSpawnFailure));
      }
      return { wasReady, stderrTail: recentStderr.join(" | ") };
    },
  };
  const readyTimeoutMs = deps.readyTimeoutMs;
  if (readyTimeoutMs !== undefined && !readySettled) {
    readyTimer = setTimeout(() => {
      selfFail(
        createSshError(
          "transport.timeout",
          new Error(`Agent handshake exceeded ${readyTimeoutMs}ms`),
        ),
      );
    }, readyTimeoutMs);
    readyTimer.unref?.();
  }
  return pipe;
}
