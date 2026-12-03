export function windowsBuildOf(platform: string, systemVersion: string): number | undefined {
  if (platform !== "win32") return undefined;
  const build = Number(systemVersion.split(".")[2]);
  return Number.isInteger(build) && build > 0 ? build : undefined;
}
