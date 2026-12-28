import { RpcErrorCode } from "../../../../packages/remote-protocol/src";
import type { CliServices } from "../cli/context";
import { RpcFailure } from "./room";

export abstract class DeviceWatches<Watch extends { from: string }> {
  protected readonly watches = new Map<string, Watch>();

  protected constructor(
    private readonly services: () => CliServices | null,
    private readonly unwatchCommand: "chat.unwatch" | "terminal.unwatch",
    private readonly perDevice: number,
  ) {}

  ended(watchId: string): void {
    this.watches.delete(watchId);
  }

  async dropDevice(deviceId: string): Promise<void> {
    for (const [id, watch] of [...this.watches]) {
      if (watch.from === deviceId) await this.end(id);
    }
  }

  async dropAll(): Promise<void> {
    for (const id of [...this.watches.keys()]) await this.end(id);
  }

  watchers(): string[] {
    return [...new Set([...this.watches.values()].map((w) => w.from))];
  }

  protected servicesOrFail(): CliServices {
    const services = this.services();
    if (!services) throw new RpcFailure(RpcErrorCode.Unavailable, "the app is still starting");
    return services;
  }

  protected async makeRoom(from: string): Promise<void> {
    const mine = [...this.watches].filter(([, w]) => w.from === from);
    if (mine.length < this.perDevice) return;
    const [oldest] = mine[0] ?? [];
    if (oldest) await this.end(oldest);
  }

  protected owned(from: string, watchId: string): Watch {
    const watch = this.watches.get(watchId);
    if (!watch || watch.from !== from) throw new RpcFailure(RpcErrorCode.NotFound, "no such watch");
    return watch;
  }

  protected async endOwned(from: string, watchId: string): Promise<void> {
    this.owned(from, watchId);
    await this.end(watchId);
  }

  protected stopInApp(watchId: string): Promise<unknown> | undefined {
    return this.services()
      ?.ui(this.unwatchCommand, { watchId })
      .catch(() => {});
  }

  protected async end(watchId: string): Promise<void> {
    this.watches.delete(watchId);
    await this.stopInApp(watchId);
  }
}
