import type { IWindowsPty } from "@xterm/xterm";
import type { WorkspaceLocation } from "../../../shared/types/workspace";

export function windowsPtyFor(
  host: { platform: string; windowsBuild?: number | undefined },
  location: WorkspaceLocation | undefined,
): IWindowsPty | undefined {
  if (host.platform !== "win32" || location?.kind !== "local") return undefined;
  return host.windowsBuild
    ? { backend: "conpty", buildNumber: host.windowsBuild }
    : { backend: "conpty" };
}
