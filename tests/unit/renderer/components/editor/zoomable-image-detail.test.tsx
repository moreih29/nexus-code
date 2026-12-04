import { describe, expect, test } from "bun:test";
import { act } from "react";
import { ZoomableImage } from "../../../../../src/renderer/components/editor/preview/image-preview";
import { withTestDom } from "../../../../helpers/test-dom";

async function shown(natural: { w: number; h: number }): Promise<number> {
  let asked = 0;
  await withTestDom(async (host, root) => {
    Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800 }),
    });
    await act(async () =>
      root.render(
        <ZoomableImage
          src="data:image/jpeg;base64,c21hbGw="
          alt="large.png"
          onNeedsDetail={() => asked++}
          fill
        />,
      ),
    );
    const img = host.querySelector("img")!;
    Object.defineProperty(img, "naturalWidth", { value: natural.w });
    Object.defineProperty(img, "naturalHeight", { value: natural.h });
    await act(async () => img.dispatchEvent(new window.Event("load")));
  });
  return asked;
}

describe("an image drawn from a smaller copy", () => {
  test("asks for more detail once it is drawn larger than its own pixels", async () => {
    expect(await shown({ w: 400, h: 300 })).toBe(1);
  });

  test("asks for nothing while it is drawn at or below its own pixels", async () => {
    expect(await shown({ w: 4000, h: 3000 })).toBe(0);
  });
});
