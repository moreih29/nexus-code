import type { TerminalLike } from "./controller-types";
import { restWhileHidden } from "./rest-while-hidden";

type PlacedTerminal = Pick<TerminalLike, "element" | "open" | "options">;

function defaultSpacing(element: HTMLElement): string | undefined {
  return element.querySelector<HTMLElement>(".xterm-rows")?.style.letterSpacing;
}

function measureAgain({ options }: PlacedTerminal): void {
  options.linkHandler = options.linkHandler ? { ...options.linkHandler } : null;
}

export function openTerminal(term: PlacedTerminal, container: HTMLElement): () => void {
  const shown = () => container.clientWidth > 0 && container.clientHeight > 0;
  let resting = !shown();
  let measuredSpacing: string | undefined;
  term.open(resting ? document.createElement("div") : container);
  return () => {
    const { element } = term;
    if (!element || resting === !shown()) return;
    resting = !resting;
    if (resting) measuredSpacing = defaultSpacing(element);
    else if (element.parentElement !== container) container.append(element);
    restWhileHidden(element, container);
    if (!resting && defaultSpacing(element) !== measuredSpacing) measureAgain(term);
  };
}
