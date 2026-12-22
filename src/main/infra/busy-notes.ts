export const BUSY_MIN_MS = 200;
const MAX_NOTES = 5;

interface BusyNote {
  readonly name: string;
  readonly ms: number;
}

let notes: BusyNote[] = [];

export function timed<T>(name: string | (() => string), run: () => T): T {
  const startedAt = performance.now();
  try {
    return run();
  } finally {
    noteBusy(name, performance.now() - startedAt);
  }
}

export function noteBusy(name: string | (() => string), ms: number): void {
  if (ms < BUSY_MIN_MS) return;
  notes.push({ name: typeof name === "string" ? name : name(), ms });
  if (notes.length > MAX_NOTES) notes = notes.sort((a, b) => b.ms - a.ms).slice(0, MAX_NOTES);
}

export function takeBusyNotes(): string[] {
  const taken = notes.sort((a, b) => b.ms - a.ms);
  notes = [];
  return taken.map(({ name, ms }) => `${name} ${Math.round(ms)}ms`);
}
