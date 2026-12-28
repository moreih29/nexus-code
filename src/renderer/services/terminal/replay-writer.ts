import { LineRedraws } from "./line-redraws";
import type { ReplayPart, TerminalDimensions } from "./types";

type ReplayTarget = Parameters<LineRedraws["write"]>[0];

export class ReplayWriter {
  private readonly redraws = new LineRedraws();
  private writesPending = 0;
  private held: TerminalDimensions | null = null;
  private ended = false;

  constructor(private readonly onReleased: (size: TerminalDimensions) => void) {}

  get writing(): boolean {
    return this.writesPending > 0;
  }

  get holdsSize(): boolean {
    return this.held !== null;
  }

  write(term: ReplayTarget, chunk: string, { size, end }: ReplayPart): void {
    if (size) {
      this.held = size;
      this.ended = end;
      if (term.cols !== size.cols || term.rows !== size.rows) term.resize(size.cols, size.rows);
    }
    this.writesPending += 1;
    this.redraws.write(term, chunk, () => {
      this.writesPending -= 1;
      if (this.ended && !this.writing) this.release();
    });
  }

  writeLive(term: ReplayTarget, chunk: string, shown: () => void): void {
    if (!this.ended) this.release();
    this.redraws.write(term, chunk, shown);
  }

  private release(): void {
    const size = this.held;
    this.held = null;
    this.ended = false;
    if (size) this.onReleased(size);
  }
}
