import { expect, test } from "bun:test";
import { act } from "react";
import { PortalPlace } from "../../../../../../src/renderer/components/workspace/content/portal-place";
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
  return (
    <PortalPlace parent={slot ?? park}>
      <p>chat</p>
    </PortalPlace>
  );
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

function Beside({ onGone }: { onGone: () => void }) {
  return (
    <aside
      ref={(el) => {
        if (!el) onGone();
      }}
    />
  );
}

test("the place is read before a panel that leaves with the pane changes its width", async () => {
  await withTestDom(async (host, root) => {
    const size = { scrollHeight: 300 };
    const panes = (shown: boolean) => (
      <>
        <ViewParkRoot />
        {shown && <Beside onGone={() => Object.assign(size, { scrollHeight: 500 })} />}
        {shown && <div ref={setSlot} data-slot />}
        <Hosted key="hosted" />
      </>
    );
    await act(async () => root.render(panes(true)));
    const view = host.querySelector("p") as HTMLElement;
    const target = view.parentElement as HTMLElement;
    const inSlot = () => target.parentElement?.hasAttribute("data-slot") === true;
    Object.defineProperty(target, "clientHeight", { get: () => (inSlot() ? 100 : 0) });
    Object.defineProperties(view, {
      clientHeight: { get: () => (inSlot() ? 100 : 0) },
      clientWidth: { get: () => (inSlot() ? 100 : 0) },
      scrollHeight: { get: () => size.scrollHeight },
      scrollTop: { value: 200, writable: true },
      scrollLeft: { value: 0, writable: true },
    });
    const scrolled = document.createEvent("Event");
    scrolled.initEvent("scroll", false, false);
    view.dispatchEvent(scrolled);

    await act(async () => root.render(panes(false)));
    expect(inSlot()).toBe(false);
    view.scrollTop = 0;
    await act(async () => root.render(panes(true)));
    expect(inSlot()).toBe(true);
    expect(view.scrollTop).toBe(500);
  });
});
