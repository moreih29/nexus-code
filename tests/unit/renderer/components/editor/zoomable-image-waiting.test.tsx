import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ZoomableImage } from "../../../../../src/renderer/components/editor/preview/image-preview";

describe("ZoomableImage without a source yet", () => {
  test("renders no image element, so no broken-image icon or alt text shows", () => {
    const html = renderToStaticMarkup(<ZoomableImage src={undefined} alt="assets/logo.png" />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("assets/logo.png");
  });

  test("renders the image once the source is known", () => {
    const html = renderToStaticMarkup(
      <ZoomableImage src="nexus-file://ws/assets/logo.png?v=1" alt="assets/logo.png" />,
    );
    expect(html).toContain("<img");
    expect(html).toContain("assets/logo.png");
  });
});
