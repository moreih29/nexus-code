import { isRecord } from "./is-record";

export function errorKind(error: unknown): string | null {
  return isRecord(error) && typeof error.kind === "string" ? error.kind : null;
}
