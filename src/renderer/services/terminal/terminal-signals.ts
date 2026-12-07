import { STARTUP_INPUT_MAX_WAIT_MS, STARTUP_INPUT_QUIET_MS } from "./pty-client";
import type { TerminalInputCheckpoint } from "./types";

function waitFor(waiters: Set<(value: boolean) => void>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (value: boolean) => {
      clearTimeout(timer);
      waiters.delete(done);
      resolve(value);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    waiters.add(done);
  });
}

export class TerminalSignals {
  private ended = false;
  private ready = false;
  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private maxTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly readyWaiters = new Set<(ready: boolean) => void>();
  private readonly outputWaiters = new Set<(shown: boolean) => void>();
  private readonly outputListeners = new Set<(ended: boolean) => void>();
  private readonly inputListeners = new Set<() => void>();
  private checkpoint: TerminalInputCheckpoint = { hasInput: false };

  nextOutput(timeoutMs: number): Promise<boolean> {
    if (this.ended) return Promise.resolve(false);
    return waitFor(this.outputWaiters, timeoutMs);
  }

  onOutput(listener: (ended: boolean) => void): () => void {
    if (this.ended) {
      listener(true);
      return () => {};
    }
    this.outputListeners.add(listener);
    return () => this.outputListeners.delete(listener);
  }

  outputArrived(): void {
    for (const waiter of [...this.outputWaiters]) waiter(true);
  }

  outputShown(): void {
    for (const listener of [...this.outputListeners]) listener(false);
  }

  inputCheckpoint(): TerminalInputCheckpoint {
    return this.checkpoint;
  }

  onInput(listener: () => void): () => void {
    this.inputListeners.add(listener);
    return () => this.inputListeners.delete(listener);
  }

  inputTaken(): void {
    this.checkpoint = { hasInput: true };
    for (const listener of this.inputListeners) listener();
  }

  whenReady(timeoutMs: number): Promise<boolean> {
    if (this.ended) return Promise.resolve(false);
    if (this.ready) return Promise.resolve(true);
    return waitFor(this.readyWaiters, timeoutMs);
  }

  markReady(): void {
    if (this.ready || this.ended) return;
    this.ready = true;
    clearTimeout(this.quietTimer);
    clearTimeout(this.maxTimer);
    for (const waiter of [...this.readyWaiters]) waiter(true);
  }

  startingOutput(): void {
    if (this.ready) return;
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => this.markReady(), STARTUP_INPUT_QUIET_MS);
  }

  spawned(): void {
    this.maxTimer = setTimeout(() => this.markReady(), STARTUP_INPUT_MAX_WAIT_MS);
  }

  end(): void {
    this.ended = true;
    clearTimeout(this.quietTimer);
    clearTimeout(this.maxTimer);
    for (const waiter of [...this.readyWaiters]) waiter(false);
    for (const waiter of [...this.outputWaiters]) waiter(false);
    for (const listener of [...this.outputListeners]) listener(true);
    this.outputListeners.clear();
    this.inputListeners.clear();
  }
}
