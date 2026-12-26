export const PING_EVERY_MS = 5000;
export const PONG_WITHIN_MS = 10_000;

export interface PingedSocket {
  ping(): void;
  on(event: "pong", listener: () => void): unknown;
}

export class VoiceHeartbeat {
  private readonly timer: ReturnType<typeof setInterval>;
  private pingedAt: number | null = null;
  private reachedAt: number | null = null;
  private lost: number | undefined;

  constructor(
    socket: PingedSocket,
    dead: () => void,
    private readonly now: () => number = Date.now,
  ) {
    socket.on("pong", () => {
      if (this.pingedAt === null) return;
      this.reachedAt = this.pingedAt;
      this.pingedAt = null;
    });
    const beat = () => {
      const at = this.now();
      if (this.pingedAt === null) {
        this.pingedAt = at;
        socket.ping();
      } else if (this.reachedAt !== null && at - this.pingedAt >= PONG_WITHIN_MS) {
        this.lost = at - this.reachedAt;
        this.stop();
        dead();
      }
    };
    beat();
    this.timer = setInterval(beat, PING_EVERY_MS);
  }

  get lostMs(): number | undefined {
    return this.lost;
  }

  stop(): void {
    clearInterval(this.timer);
  }
}
