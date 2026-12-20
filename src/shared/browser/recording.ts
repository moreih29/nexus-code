export const RECORD_DEFAULT_SECONDS = 120;
export const RECORD_MAX_SECONDS = 600;
export const RECORD_CHUNK_MAX_BYTES = 8 * 1024 * 1024;
export const RECORD_FRAMES_MAX_BYTES = 16 * 1024 * 1024;
export const RECORD_FRAME_LIMIT = 24;
export const RECORD_FRAME_EVERY_MS = 1000;
export const RECORD_FRAME_WIDTH = 480;
export const RECORD_SHEET_COLUMNS = 4;
export const RECORD_LABEL_HEIGHT = 22;

export const RECORD_ENDINGS = ["stopped", "time", "closed", "failed"] as const;
export type RecordEnding = (typeof RECORD_ENDINGS)[number];

export interface RecordedFrame<T> {
  readonly atMs: number;
  readonly picture: T;
}

export function thinFrames<T>(frames: readonly RecordedFrame<T>[]): RecordedFrame<T>[] {
  return frames.filter((_frame, index) => index % 2 === 0);
}

export function frameLabel(atMs: number): string {
  const seconds = Math.floor(atMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export interface SheetLayout {
  readonly width: number;
  readonly height: number;
  readonly cells: readonly { readonly x: number; readonly y: number }[];
}

export function sheetLayout(count: number, cellWidth: number, cellHeight: number): SheetLayout {
  const columns = Math.max(1, Math.min(RECORD_SHEET_COLUMNS, count));
  const rows = Math.max(1, Math.ceil(count / columns));
  const rowHeight = cellHeight + RECORD_LABEL_HEIGHT;
  return {
    width: columns * cellWidth,
    height: rows * rowHeight,
    cells: Array.from({ length: count }, (_cell, index) => ({
      x: (index % columns) * cellWidth,
      y: Math.floor(index / columns) * rowHeight,
    })),
  };
}

export function framesFileOf(file: string): string {
  return `${file.replace(/\.webm$/i, "")}.frames.png`;
}
