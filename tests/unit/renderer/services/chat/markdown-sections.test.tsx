import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownBody } from "../../../../../src/renderer/components/ui/markdown-body";
import { markdownSections } from "../../../../../src/renderer/services/chat/markdown-sections";

const filler = `${"word ".repeat(450).trim()}\n\n`;

function shown(source: string): string {
  return renderToStaticMarkup(<MarkdownBody source={source} />).replace(/>\n</g, "><");
}

function shownInSections(source: string): string {
  return markdownSections(source)
    .map((section) => shown(section))
    .join("");
}

describe("markdownSections", () => {
  test("keeps a short text whole", () => {
    expect(markdownSections("one\n\ntwo\n\nthree")).toEqual(["one\n\ntwo\n\nthree"]);
  });

  test("the sections join back into the text", () => {
    const text = `${filler}## Next\n\n${filler}- a\n\n- b\n\n${filler}last`;
    const sections = markdownSections(text);
    expect(sections.length).toBeGreaterThan(2);
    expect(sections.join("")).toBe(text);
  });

  test("starts a section only at a paragraph or a heading after a blank line", () => {
    const text = `${filler}- one\n\n- two\n\n  inside\n\n> quote\n\n1. first\n\n${filler}end`;
    for (const section of markdownSections(text).slice(1)) {
      expect(section).toMatch(/^[\p{L}#]/u);
    }
  });

  test("does not cut inside a code fence", () => {
    const code = `\`\`\`\`md\n${filler}\`\`\`\nstill code\n\n${filler}# not a heading\n\n\`\`\`\`\n\n`;
    const text = `${filler}${code}${filler}after`;
    const sections = markdownSections(text);
    const holder = sections.filter((section) => section.includes("still code"));
    expect(holder).toHaveLength(1);
    expect(holder[0]).toContain("# not a heading");
    expect(holder[0]).toContain("````\n\n");
  });

  test("a line of inline code that looks like a fence opens nothing", () => {
    const text = `${filler}\`\`\`not a fence\`\`\`\n\n${filler}${filler}tail`;
    expect(markdownSections(text).length).toBeGreaterThan(2);
  });

  test("sections render the same as the whole text", () => {
    const list = "1. one\n\n   more of one\n\n2. two\n\n";
    const table = "| a | b |\n|---|---|\n| 1 | 2 |\n\n";
    const code = "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n";
    const text = `# Title\n\n${filler}${list}${filler}## Part\n\n${table}${filler}${code}${filler}> quote\n\n> again\n\n${filler}Setext\n======\n\n${filler}한글 문단\n\n${filler}end`;
    expect(markdownSections(text).length).toBeGreaterThan(4);
    expect(shownInSections(text)).toBe(shown(text));
  });
});
