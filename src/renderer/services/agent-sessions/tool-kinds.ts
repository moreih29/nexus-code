export const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "Delete"]);
export const COMMAND_TOOLS = new Set(["Bash", "BashOutput", "PowerShell", "KillShell"]);
export const SEARCH_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "WebSearch", "WebFetch"]);

export function isKnownTool(name: string): boolean {
  return EDIT_TOOLS.has(name) || COMMAND_TOOLS.has(name) || SEARCH_TOOLS.has(name);
}
