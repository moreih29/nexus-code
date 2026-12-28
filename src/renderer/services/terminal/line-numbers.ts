const MAY_CHANGE_AT_END = 100;
const ENOUGH_ALIKE = 3;

function continues(older: readonly string[], newer: readonly string[], cut: number): boolean {
  const shared = Math.min(older.length - cut, newer.length);
  const compared = Math.max(Math.min(shared, ENOUGH_ALIKE), shared - MAY_CHANGE_AT_END);
  if (compared <= 0) return false;
  for (let i = 0; i < compared; i++) if (older[cut + i] !== newer[i]) return false;
  return true;
}

export function linesCutFromHead(before: readonly string[], after: readonly string[]): number {
  for (let moved = 0; moved < Math.max(before.length, after.length); moved++) {
    if (continues(before, after, moved)) return moved;
    if (continues(after, before, moved)) return -moved;
  }
  return 0;
}
