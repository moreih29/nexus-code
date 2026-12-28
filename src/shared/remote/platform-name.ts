const NAMES: ReadonlyMap<string, string> = new Map([
  ["darwin", "macOS"],
  ["win32", "Windows"],
  ["linux", "Linux"],
  ["ios", "iOS"],
  ["android", "Android"],
  ["web", "Web"],
]);

export function platformName(platform: string): string {
  return NAMES.get(platform) ?? platform;
}
