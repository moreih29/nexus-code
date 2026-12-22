import { withoutControls } from "./pick";

export interface PageDialog {
  readonly type: string;
  readonly message: string;
  readonly url: string;
}

export const LEAVE_ASKED =
  "The page asks before it is left, and it stayed. Leave it with nexus browser dialog accept, or stay with dismiss.";

export function dialogText(dialog: PageDialog): string {
  if (dialog.type === "beforeunload") return LEAVE_ASKED;
  const what = `shows ${/^[aeiou]/.test(dialog.type) ? "an" : "a"} ${dialog.type} dialog: ${JSON.stringify(withoutControls(dialog.message))}`;
  return `The page ${what}. Answer it with nexus browser dialog accept, or dismiss.`;
}
