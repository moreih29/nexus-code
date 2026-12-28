import type { TerminalLike } from "./controller-types";
import { restWhileHidden } from "./rest-while-hidden";

export function openTerminal(
  term: Pick<TerminalLike, "element" | "open">,
  container: HTMLElement,
  onAttach: () => void,
): () => void {
  const shown = () => container.clientWidth > 0 && container.clientHeight > 0;
  term.open(shown() ? container : document.createElement("div"));
  return () => {
    const { element } = term;
    if (!element) return;
    if (element.parentElement !== container) {
      if (!shown()) return;
      container.append(element);
      onAttach();
    }
    restWhileHidden(element, container);
  };
}
