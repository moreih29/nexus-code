export const KEYS_KEPT = 200;

export class OnceByKey {
  private readonly made = new Map<string, Promise<unknown>>();

  run<T>(name: readonly string[], make: () => Promise<T>): Promise<T> {
    const id = JSON.stringify(name);
    const known = this.made.get(id) as Promise<T> | undefined;
    if (known) return known;
    const making = make();
    this.made.set(id, making);
    for (const oldest of this.made.keys()) {
      if (this.made.size <= KEYS_KEPT) break;
      this.made.delete(oldest);
    }
    making.catch(() => {
      if (this.made.get(id) === making) this.made.delete(id);
    });
    return making;
  }
}
