import { Plus } from "lucide-react";
import { Tabs } from "radix-ui";
import { type ComponentProps, type ReactNode, type Ref, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { fadeMask, useStripOverflow } from "@/hooks/use-strip-overflow";
import { useTabInSight } from "@/hooks/use-tab-in-sight";
import { OverflowTabsMenu } from "./overflow-tabs-menu";

export const TAB_STRIP_CLASS = "flex items-center h-9 shrink-0 px-1.5";

export function TabStrip({
  ids,
  activeId,
  listRef,
  renderHidden,
  onSelectHidden,
  newTab,
  children,
}: {
  ids: readonly string[];
  activeId: string | null;
  listRef?: Ref<HTMLDivElement>;
  renderHidden: (id: string) => ReactNode;
  onSelectHidden: (id: string) => void;
  newTab: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const stripRef = useRef<HTMLDivElement | null>(null);
  useTabInSight(stripRef, activeId, (strip) =>
    strip.querySelector('[role="tab"][data-state="active"]'),
  );
  const overflow = useStripOverflow(stripRef, ids, (strip, id) =>
    strip.querySelector(`[data-tab-id="${CSS.escape(id)}"]`),
  );
  return (
    <>
      <div
        ref={stripRef}
        className="h-full min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        style={{ maskImage: fadeMask(overflow) }}
      >
        <Tabs.List
          ref={listRef}
          className="relative flex items-center h-full w-max"
          aria-label={t("tabBar.open_tabs")}
        >
          {children}
        </Tabs.List>
      </div>
      <OverflowTabsMenu
        hidden={overflow.hidden}
        renderTab={renderHidden}
        onSelect={onSelectHidden}
      />
      {newTab}
    </>
  );
}

export function NewTabButton(props: ComponentProps<typeof Button>) {
  const { t } = useTranslation();
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-8 shrink-0 text-muted-foreground hover:text-foreground ml-0"
      aria-label={t("tabBar.new_tab")}
      {...props}
    >
      <Plus aria-hidden width={16} height={16} strokeWidth={1.5} />
    </Button>
  );
}
