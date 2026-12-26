import { expect, test } from "bun:test";
import { act } from "react";
import { createPortal } from "react-dom";
import { usePortalPlace } from "../../../../../../src/renderer/components/workspace/content/move-portal-target";
import {
  slotRegistry,
  useSlotElement,
} from "../../../../../../src/renderer/components/workspace/content/slot-registry";
import {
  useViewPark,
  ViewParkRoot,
} from "../../../../../../src/renderer/components/workspace/content/view-park";
import { withTestDom } from "../../../../../helpers/test-dom";

const setSlot = (el: HTMLElement | null) => slotRegistry.set("w1", "leaf", el);

function Hosted() {
  const slot = useSlotElement("w1", "leaf");
  const park = useViewPark();
  return createPortal(<p>chat</p>, usePortalPlace(slot ?? park));
}

function Panes({ split }: { split: boolean }) {
  const pane = <div ref={setSlot} data-slot />;
  return (
    <>
      <ViewParkRoot />
      {split ? (
        <section>
          <div>{pane}</div>
        </section>
      ) : (
        <article>{pane}</article>
      )}
      <Hosted />
    </>
  );
}

test("what a pane shows never leaves the document as panes split and close", async () => {
  await withTestDom(async (host, root) => {
    await act(async () => root.render(<Panes split />));
    const shown = host.querySelector("p");
    const left: Node[] = [];
    const removeChild = host.removeChild;
    Object.defineProperty(host, "removeChild", {
      value: (child: Node) => {
        if (child.contains(shown)) left.push(child);
        return removeChild.call(host, child);
      },
    });
    for (const split of [false, true]) {
      await act(async () => root.render(<Panes split={split} />));
      expect(host.querySelector("[data-slot] p")).toBe(shown);
    }
    expect(left).toEqual([]);
  });
});
