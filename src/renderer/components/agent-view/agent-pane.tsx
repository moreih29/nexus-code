import { Columns2, Rows2, SquareArrowOutUpRight, X } from "lucide-react";
import { Tabs as RadixTabs } from "radix-ui";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SplitLeaf } from "@/engine";
import { fadeMask, useStripOverflow } from "@/hooks/use-strip-overflow";
import { useTabInSight } from "@/hooks/use-tab-in-sight";
import { shortcutFor } from "@/keybindings/shortcut-labels";
import { openInWorkspace } from "@/services/agent-sessions/actions";
import type { Agents } from "@/services/agent-view/agents";
import type { EndedAgent } from "@/services/agent-view/ended";
import {
  type AgentLayout,
  closeLeaf,
  isRemoteKey,
  parseSessionKey,
  placeKey,
  removeKey,
  selectKey,
  setActiveLeaf,
  splitLeaf,
} from "@/services/agent-view/layout";
import { useAgentResumeCheckpoint } from "@/services/agent-view/resume-terminal";
import { focusPanelTab } from "@/services/agent-view/show";
import { useAgentViewStore } from "@/state/stores/agent-view";
import { useRemoteViewStore } from "@/state/stores/remote-view";
import { useTabsStore } from "@/state/stores/tabs";
import { listenForPaneActivation } from "@/utils/pane-activation";
import { isRemoteFileKey, parseRemoteFileKey } from "../../../shared/fs/remote-file-key";
import { COMMANDS } from "../../../shared/keybindings/commands";
import type { DropZone } from "../../types/workbench-dnd";
import { IconButton } from "../ui/icon-button";
import { AGENT_VIEW_SLOTS, slotRegistry } from "../workspace/content/slot-registry";
import { DropIndicator } from "../workspace/dnd/drop-indicator";
import { zoneFromCoords } from "../workspace/dnd/use-drop-target";
import { OverflowTabsMenu } from "../workspace/tabs/overflow-tabs-menu";
import { EmptyPane, goToTabLabel, OfflinePane, RemotePaneHost } from "./agent-pane-parts";
import {
  AgentTab,
  AgentTabLabel,
  panelTabMenu,
  RemoteFileTab,
  RemoteFileTabFace,
  RemoteTab,
  RemoteTabFace,
  WorkspaceChip,
} from "./agent-pane-tabs";
import {
  agentDragKey,
  insertionIndex,
  isAgentDrag,
  type TabInsertion,
  tabInsertion,
  ZONE_DIRECTION,
} from "./drag";
import { EndedBar } from "./ended-bar";
import { RemoteFilePane } from "./remote-file-pane";
import { DeviceChip } from "./remote-session-row";

function update(change: (layout: AgentLayout) => AgentLayout): void {
  useAgentViewStore.getState().update(change);
}

export const AgentPane = memo(function AgentPane({
  leaf,
  agents,
  ended,
}: {
  leaf: SplitLeaf;
  agents: Agents;
  ended: ReadonlyMap<string, EndedAgent>;
}) {
  const { t } = useTranslation();
  const isActive = useAgentViewStore((s) => s.activeLeafId === leaf.id);
  const split = useAgentViewStore((s) => s.root.kind === "split");
  const lit = useAgentViewStore((s) => s.hoveredKey !== null && leaf.tabIds.includes(s.hoveredKey));
  const front = leaf.activeTabId !== null ? parseSessionKey(leaf.activeTabId) : null;
  const frontFile = leaf.activeTabId !== null ? parseRemoteFileKey(leaf.activeTabId) : null;
  const frontEnded = leaf.activeTabId !== null ? ended.get(leaf.activeTabId) : undefined;
  const frontKind = useTabsStore((s) =>
    front ? s.byWorkspace[front.workspaceId]?.[front.tabId]?.type : undefined,
  );
  const viewShown = useAgentViewStore((s) => s.mode === "agents");
  const frontAgent = leaf.activeTabId !== null ? agents.byKey.get(leaf.activeTabId) : undefined;
  const resumeCheckpoint = useAgentResumeCheckpoint(viewShown ? frontAgent?.session : undefined);

  const slotElRef = useRef<HTMLElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const findTab = (strip: HTMLElement, key: string) =>
    strip.querySelector(`[data-agent-tab="${CSS.escape(key)}"]`);
  useTabInSight(stripRef, leaf.activeTabId, (strip) => findTab(strip, leaf.activeTabId ?? ""));
  const overflow = useStripOverflow(stripRef, leaf.tabIds, findTab);
  const slotRef = useCallback(
    (el: HTMLElement | null) => {
      slotElRef.current = el;
      slotRegistry.set(AGENT_VIEW_SLOTS, leaf.id, el);
    },
    [leaf.id],
  );

  const [outerEl, setOuterEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!outerEl) return;
    return listenForPaneActivation(outerEl, () =>
      update((layout) => setActiveLeaf(layout, leaf.id)),
    );
  }, [outerEl, leaf.id]);

  const [dropZone, setDropZone] = useState<DropZone | null>(null);
  const [insertion, setInsertion] = useState<TabInsertion | null>(null);
  useEffect(() => {
    if (!outerEl) return;
    let depth = 0;
    const reset = () => {
      depth = 0;
      setDropZone(null);
      setInsertion(null);
    };
    const zoneOf = (e: DragEvent): DropZone => {
      const slot = slotElRef.current;
      return slot ? zoneFromCoords(slot.getBoundingClientRect(), e.clientX, e.clientY) : "center";
    };
    const insertionOf = (e: DragEvent): TabInsertion | null => {
      const bar = barRef.current;
      const strip = stripRef.current;
      if (!bar || !strip) return null;
      const r = bar.getBoundingClientRect();
      const over =
        e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
      return over ? tabInsertion(strip, e.clientX) : null;
    };
    const onEnter = (e: DragEvent) => {
      if (!isAgentDrag(e.dataTransfer)) return;
      depth++;
      e.preventDefault();
    };
    const onOver = (e: DragEvent) => {
      if (!isAgentDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      const next = insertionOf(e);
      setInsertion((prev) =>
        prev && next && prev.x === next.x && prev.before === next.before ? prev : next,
      );
      const zone = next ? null : zoneOf(e);
      setDropZone((prev) => (prev === zone ? prev : zone));
    };
    const onLeave = (e: DragEvent) => {
      if (!isAgentDrag(e.dataTransfer)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        setDropZone(null);
        setInsertion(null);
      }
    };
    const onDrop = (e: DragEvent) => {
      if (!isAgentDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      const key = agentDragKey(e.dataTransfer);
      const at = insertionOf(e);
      const zone = zoneOf(e);
      reset();
      if (
        key === null ||
        (isRemoteFileKey(key) && !useAgentViewStore.getState().remoteFiles.has(key))
      ) {
        return;
      }
      update((layout) =>
        at
          ? placeKey(layout, key, leaf.id, undefined, insertionIndex(leaf.tabIds, key, at.before))
          : placeKey(layout, key, leaf.id, zone === "center" ? undefined : ZONE_DIRECTION[zone]),
      );
      focusPanelTab(key);
    };
    outerEl.addEventListener("dragenter", onEnter, true);
    outerEl.addEventListener("dragover", onOver, true);
    outerEl.addEventListener("dragleave", onLeave, true);
    outerEl.addEventListener("drop", onDrop, true);
    window.addEventListener("dragend", reset);
    return () => {
      outerEl.removeEventListener("dragenter", onEnter, true);
      outerEl.removeEventListener("dragover", onOver, true);
      outerEl.removeEventListener("dragleave", onLeave, true);
      outerEl.removeEventListener("drop", onDrop, true);
      window.removeEventListener("dragend", reset);
    };
  }, [outerEl, leaf.id, leaf.tabIds]);

  const select = (key: string) => {
    update((layout) => selectKey(layout, leaf.id, key));
    focusPanelTab(key);
  };
  const remove = (key: string) => update((layout) => removeKey(layout, key));
  const removeAll = (keys: readonly string[]) =>
    update((layout) => keys.reduce((next, key) => removeKey(next, key), layout));
  const splitTo = (direction: "right" | "down") =>
    update((layout) => splitLeaf(layout, leaf.id, direction));

  const workspaceIds = new Set(leaf.tabIds.map((key) => parseSessionKey(key)?.workspaceId));
  const [onlyWorkspace] = workspaceIds;
  const sharedWorkspace = workspaceIds.size === 1 ? onlyWorkspace : undefined;
  const sharedDevice = useRemoteViewStore((s) => {
    const targets = leaf.tabIds.map((key) => s.targets.get(key));
    const first = targets[0];
    return first && targets.every((t) => t?.deviceId === first.deviceId)
      ? first.deviceName
      : undefined;
  });

  return (
    <div
      ref={setOuterEl}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-(--radius-island) island-surface"
      data-testid="agent-pane"
      data-leaf-id={leaf.id}
    >
      <div ref={barRef} className="flex h-9 shrink-0 items-center gap-1 overflow-hidden px-1.5">
        {sharedWorkspace && <WorkspaceChip workspaceId={sharedWorkspace} className="ml-1" />}
        {sharedDevice !== undefined && <DeviceChip name={sharedDevice} className="ml-1" />}
        <RadixTabs.Root
          value={leaf.activeTabId ?? ""}
          onValueChange={(key) => update((layout) => selectKey(layout, leaf.id, key))}
          className="flex h-full min-w-0 flex-1 items-center"
        >
          <div
            ref={stripRef}
            className="relative h-full min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{ maskImage: fadeMask(overflow) }}
          >
            <RadixTabs.List
              aria-label={t("tabBar.open_tabs")}
              className="flex h-full w-max items-center gap-0.5"
            >
              {leaf.tabIds.map((key, index) => {
                const menu = panelTabMenu(leaf.tabIds, index, removeAll);
                return isRemoteKey(key) ? (
                  <RemoteTab
                    key={key}
                    sessionKey={key}
                    showDevice={sharedDevice === undefined}
                    menu={menu}
                    onRemove={() => remove(key)}
                  />
                ) : isRemoteFileKey(key) ? (
                  <RemoteFileTab key={key} fileKey={key} menu={menu} onRemove={() => remove(key)} />
                ) : (
                  <AgentTab
                    key={key}
                    sessionKey={key}
                    agents={agents}
                    showWorkspace={sharedWorkspace === undefined}
                    menu={menu}
                    onRemove={() => remove(key)}
                  />
                );
              })}
            </RadixTabs.List>
            {insertion && (
              <div
                aria-hidden
                className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-primary"
                style={{ left: insertion.x, transform: "translateX(-1px)" }}
              />
            )}
          </div>
        </RadixTabs.Root>
        <OverflowTabsMenu
          hidden={overflow.hidden}
          renderTab={(key) =>
            isRemoteKey(key) ? (
              <RemoteTabFace sessionKey={key} showDevice={sharedDevice === undefined} />
            ) : isRemoteFileKey(key) ? (
              <RemoteFileTabFace fileKey={key} />
            ) : (
              <AgentTabLabel
                sessionKey={key}
                agents={agents}
                showWorkspace={sharedWorkspace === undefined}
              />
            )
          }
          onSelect={select}
        />
        <div className="flex shrink-0 items-center gap-0.5">
          {front && (
            <IconButton label={t(goToTabLabel(frontKind))} onClick={() => openInWorkspace(front)}>
              <SquareArrowOutUpRight aria-hidden className="size-3.5" />
            </IconButton>
          )}
          <IconButton
            label={t("tabBar.split_right")}
            shortcut={shortcutFor(COMMANDS.groupSplitRight)}
            onClick={() => splitTo("right")}
          >
            <Columns2 aria-hidden className="size-3.5" />
          </IconButton>
          <IconButton
            label={t("tabBar.split_down")}
            shortcut={shortcutFor(COMMANDS.groupSplitDown)}
            onClick={() => splitTo("down")}
          >
            <Rows2 aria-hidden className="size-3.5" />
          </IconButton>
          {(split || leaf.tabIds.length > 0) && (
            <IconButton
              label={t("agentView.pane.close")}
              shortcut={shortcutFor(COMMANDS.groupClose)}
              onClick={() => update((layout) => closeLeaf(layout, leaf.id))}
            >
              <X aria-hidden className="size-3.5" />
            </IconButton>
          )}
        </div>
      </div>

      <div ref={slotRef} data-agent-slot={leaf.id} className="relative min-h-0 min-w-0 flex-1">
        {leaf.tabIds.length === 0 && <EmptyPane />}
        {front && <OfflinePane workspaceId={front.workspaceId} />}
        {viewShown && frontFile && <RemoteFilePane key={leaf.activeTabId} file={frontFile} />}
        {leaf.tabIds.filter(isRemoteKey).map((key) => (
          <RemotePaneHost
            key={key}
            sessionKey={key}
            front={key === leaf.activeTabId}
            viewShown={viewShown}
          />
        ))}
        {dropZone && <DropIndicator zone={dropZone} />}
      </div>
      {frontKind === "terminal" && front && frontEnded && (
        <EndedBar
          ended={frontEnded}
          terminal={front}
          checkpoint={resumeCheckpoint(front.tabId, frontEnded.agent)}
        />
      )}

      {lit && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-20 rounded-(--radius-island) border-2 border-dashed border-[var(--state-selected-indicator)]"
        />
      )}
      {split && !isActive && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[var(--surface-island-inactive-veil)]"
        />
      )}
    </div>
  );
});
