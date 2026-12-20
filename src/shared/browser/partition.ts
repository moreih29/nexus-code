export const BROWSER_PARTITION = "persist:browser";

export function sharedBrowserPartition(partition: string): string {
  return partition.startsWith("persist:") ? BROWSER_PARTITION : partition;
}
