export const BROWSER_PARTITION = "persist:browser";

export const PRIVATE_BROWSER_PARTITION = "private-browser";

export function isPrivateBrowserPartition(partition: string): boolean {
  return partition === PRIVATE_BROWSER_PARTITION;
}

export function sharedBrowserPartition(partition: string): string {
  return partition.startsWith("persist:") ? BROWSER_PARTITION : partition;
}
