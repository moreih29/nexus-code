import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ImagePreview } from "../../../../../src/renderer/components/editor/preview/image-preview";
import * as imageFileSrc from "../../../../../src/renderer/components/editor/preview/use-image-file-src";
import * as workspaceFile from "../../../../../src/renderer/components/editor/preview/use-workspace-file";

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function render(original: string | undefined, placeholder?: string) {
  spies.push(
    spyOn(workspaceFile, "useWorkspaceFile").mockReturnValue({
      kind: "inside",
      relPath: "/repo/bench/large.png",
      url: "nexus-workspace://peer/large.png",
    }),
    spyOn(imageFileSrc, "useImageFileSrc").mockReturnValue(original),
  );
  return renderToStaticMarkup(
    <ImagePreview
      workspaceId="peer:d1:w1"
      filePath="/repo/bench/large.png"
      peerFile={{ watch: true, connection: 1 }}
      {...(placeholder ? { placeholder } : {})}
      fill
    />,
  );
}

describe("an image from another computer", () => {
  test("shows the smaller copy it already has while the original is on its way", () => {
    const html = render(undefined, "data:image/jpeg;base64,c21hbGw=");
    expect(html).toContain('src="data:image/jpeg;base64,c21hbGw="');
  });

  test("waits with nothing drawn when there is no smaller copy", () => {
    expect(render(undefined)).not.toContain("<img");
  });

  test("shows the original once it is known", () => {
    const html = render("nexus-workspace://peer/large.png?v=1", "data:image/jpeg;base64,c21hbGw=");
    expect(html).toContain('src="nexus-workspace://peer/large.png?v=1"');
  });
});

describe("the original of an image from another computer", () => {
  test("is not asked for while the smaller copy is enough", () => {
    const asked = spyOn(imageFileSrc, "useImageFileSrc").mockReturnValue(undefined);
    spies.push(
      spyOn(workspaceFile, "useWorkspaceFile").mockReturnValue({
        kind: "inside",
        relPath: "/repo/bench/large.png",
        url: "nexus-workspace://peer/large.png",
      }),
      asked,
    );
    const html = renderToStaticMarkup(
      <ImagePreview
        workspaceId="peer:d1:w1"
        filePath="/repo/bench/large.png"
        peerFile={{ watch: true, connection: 1 }}
        placeholder="data:image/jpeg;base64,c21hbGw="
        original={false}
        fill
      />,
    );
    expect(asked.mock.calls[0]?.[2]).toBeNull();
    expect(html).toContain('src="data:image/jpeg;base64,c21hbGw="');
  });
});
