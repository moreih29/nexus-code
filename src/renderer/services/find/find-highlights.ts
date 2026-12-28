export interface FindHighlights {
  adopt(scope: Document | ShadowRoot): void;
  show(ranges: readonly Range[], current: Range | undefined): void;
}

export function createFindHighlights(
  name: string,
  colors: { readonly match: string; readonly current: string },
): FindHighlights {
  let sheet: CSSStyleSheet | undefined;
  const adopted = new Set<Document | ShadowRoot>();
  return {
    adopt(scope) {
      if (adopted.has(scope)) return;
      adopted.add(scope);
      if (!sheet) {
        sheet = new CSSStyleSheet();
        sheet.replaceSync(
          `::highlight(${name}) { background-color: ${colors.match}; }\n` +
            `::highlight(${name}-current) { background-color: ${colors.current}; }`,
        );
      }
      scope.adoptedStyleSheets = [...scope.adoptedStyleSheets, sheet];
    },
    show(ranges, current) {
      const registry = CSS.highlights;
      if (ranges.length > 0) registry.set(name, new Highlight(...ranges));
      else registry.delete(name);
      if (current) {
        const highlight = new Highlight(current);
        highlight.priority = 1;
        registry.set(`${name}-current`, highlight);
      } else {
        registry.delete(`${name}-current`);
      }
    },
  };
}
