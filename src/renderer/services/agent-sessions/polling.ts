import { createLogger } from "../../../shared/log/renderer";

const log = createLogger("agent-sessions");

export function startPolling(
  read: (isLatest: () => boolean) => Promise<void>,
  everyMs: number,
): () => void {
  let stopped = false;
  let reading = false;
  let sequence = 0;
  const tick = async (): Promise<void> => {
    if (stopped || reading) return;
    reading = true;
    const mine = ++sequence;
    try {
      await read(() => !stopped && mine === sequence);
    } catch (failure) {
      log.warn(`poll failed: ${(failure as Error).message}`);
    } finally {
      reading = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), everyMs);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
