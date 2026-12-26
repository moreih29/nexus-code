export interface SleepBlocker {
  start(type: "prevent-app-suspension"): number;
  stop(id: number): unknown;
}

export class KeepAwake {
  private readonly holders = new Set<number>();
  private blocked: number | null = null;

  constructor(private readonly blocker: SleepBlocker) {}

  set(holder: number, recording: boolean): void {
    if (recording) this.holders.add(holder);
    else this.holders.delete(holder);
    if (this.holders.size && this.blocked === null)
      this.blocked = this.blocker.start("prevent-app-suspension");
    else if (!this.holders.size && this.blocked !== null) {
      this.blocker.stop(this.blocked);
      this.blocked = null;
    }
  }
}
