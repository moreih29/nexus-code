export const FIND_EVENT = "nexus:find";

export function askFind(): void {
  document.activeElement?.dispatchEvent(new CustomEvent(FIND_EVENT, { bubbles: true }));
}
