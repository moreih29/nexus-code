import { profileIdOf } from "./profiles";

export const BROWSER_PARTITION = "persist:browser";

export const PRIVATE_BROWSER_PARTITION = "private-browser";

export function isPrivateBrowserPartition(partition: string): boolean {
  return partition === PRIVATE_BROWSER_PARTITION;
}

export function sharedBrowserPartition(partition: string): string {
  if (profileIdOf(partition) !== null) return partition;
  return partition.startsWith("persist:") ? BROWSER_PARTITION : partition;
}
