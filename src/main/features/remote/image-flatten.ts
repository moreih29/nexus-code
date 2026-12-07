export function flattenOnWhite(premultipliedBgra: Uint8Array): boolean {
  let changed = false;
  for (let i = 0; i + 3 < premultipliedBgra.length; i += 4) {
    const clear = 255 - (premultipliedBgra[i + 3] ?? 255);
    if (clear === 0) continue;
    changed = true;
    premultipliedBgra[i] = Math.min(255, (premultipliedBgra[i] ?? 0) + clear);
    premultipliedBgra[i + 1] = Math.min(255, (premultipliedBgra[i + 1] ?? 0) + clear);
    premultipliedBgra[i + 2] = Math.min(255, (premultipliedBgra[i + 2] ?? 0) + clear);
    premultipliedBgra[i + 3] = 255;
  }
  return changed;
}
