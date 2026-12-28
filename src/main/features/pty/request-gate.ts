export const MAX_REQUESTS_AT_ONCE = 64;

interface Lane {
  running: number;
  readonly waiting: Array<() => void>;
}

export class RequestGate {
  private readonly lanes = new Map<string, Lane>();

  async run<T>(workspaceId: string, request: () => Promise<T>): Promise<T> {
    const lane = this.lanes.get(workspaceId) ?? { running: 0, waiting: [] };
    this.lanes.set(workspaceId, lane);
    if (lane.running < MAX_REQUESTS_AT_ONCE) lane.running += 1;
    else await new Promise<void>((start) => lane.waiting.push(start));
    try {
      return await request();
    } finally {
      const next = lane.waiting.shift();
      if (next) next();
      else {
        lane.running -= 1;
        if (lane.running === 0) this.lanes.delete(workspaceId);
      }
    }
  }
}
