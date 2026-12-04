import { describe, expect, test } from "bun:test";
import { act } from "react";
import { ZoomableImage } from "../../../../../src/renderer/components/editor/preview/image-preview";
import { withTestDom } from "../../../../helpers/test-dom";

const THUMBNAIL = "data:image/jpeg;base64,dGh1bWI=";
const SCREEN = "data:image/jpeg;base64,c2NyZWVu";

function sizeBox() {
  Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800 }),
  });
}

async function loaded(host: HTMLElement, w: number, h: number) {
  const img = host.querySelector("img")!;
  Object.defineProperty(img, "naturalWidth", { configurable: true, value: w });
  Object.defineProperty(img, "naturalHeight", { configurable: true, value: h });
  await act(async () => img.dispatchEvent(new window.Event("load")));
}

async function shown(natural: { w: number; h: number }): Promise<number> {
  let asked = 0;
  await withTestDom(async (host, root) => {
    sizeBox();
    await act(async () =>
      root.render(
        <ZoomableImage
          src={SCREEN}
          alt="large.png"
          needsDetail={{ src: SCREEN, ask: () => asked++ }}
          fill
        />,
      ),
    );
    await loaded(host, natural.w, natural.h);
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

  test("a thumbnail still drawn while the screen copy decodes asks for nothing", async () => {
    let asked = 0;
    const detail = { src: SCREEN, ask: () => asked++ };
    await withTestDom(async (host, root) => {
      sizeBox();
      const draw = (src: string, withDetail: boolean) =>
        act(async () =>
          root.render(
            <ZoomableImage
              src={src}
              alt="large.png"
              {...(withDetail ? { needsDetail: detail } : {})}
              fill
            />,
          ),
        );
      await draw(THUMBNAIL, false);
      await loaded(host, 512, 368);
      await draw(THUMBNAIL, true);
      expect(asked).toBe(0);
      await draw(SCREEN, true);
      expect(asked).toBe(0);
      await loaded(host, 2789, 2000);
      expect(asked).toBe(0);
    });
  });
});
