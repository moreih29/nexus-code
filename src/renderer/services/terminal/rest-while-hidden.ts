export function restWhileHidden(
  element: HTMLElement | undefined,
  { clientWidth, clientHeight }: Pick<HTMLElement, "clientWidth" | "clientHeight">,
): void {
  const hidden = clientWidth === 0 || clientHeight === 0;
  const contentVisibility = hidden ? "hidden" : "";
  if (!element || element.style.contentVisibility === contentVisibility) return;
  element.style.contentVisibility = contentVisibility;
  for (const style of element.querySelectorAll("style")) style.media = hidden ? "not all" : "";
}
