import type React from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { LogEntry } from "../../../../../../shared/git/types-operations";
import {
  buildCommitIndex,
  DEFAULT_LANE_WIDTH_PX,
  DEFAULT_ROW_HEIGHT_PX,
  drawGraphCanvas,
  type GraphCanvasVirtualizer,
  type GraphCanvasVisibleRow,
  type GraphDrawInputs,
} from "./canvas-draw";
import type { LaneState } from "./lane-assign";

export interface GraphCanvasProps {
  entries: readonly LogEntry[];
  laneState: LaneState;
  scrollElementRef: React.RefObject<HTMLElement | null>;
  virtualizer?: GraphCanvasVirtualizer;
  visibleRows?: readonly GraphCanvasVisibleRow[];
  rowHeight?: number;
  laneWidth?: number;
  width?: number;
  height?: number;
  viewportOffset?: number;
  pinToScrollOffset?: boolean;
  fadeRightEdge?: boolean;
  redrawKey?: unknown;
  className?: string;
  style?: React.CSSProperties;
}

export function GraphCanvas({
  entries,
  laneState,
  scrollElementRef,
  virtualizer,
  visibleRows,
  rowHeight = DEFAULT_ROW_HEIGHT_PX,
  laneWidth = DEFAULT_LANE_WIDTH_PX,
  width,
  height,
  viewportOffset = 0,
  pinToScrollOffset = true,
  fadeRightEdge = false,
  className,
  style,
}: GraphCanvasProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationFrameRef = useRef<number | null>(null);
  const commitIndex = useMemo(() => buildCommitIndex(entries), [entries]);
  const drawInputsRef = useRef<GraphDrawInputs>({
    entries,
    laneState,
    scrollElement: null,
    virtualizer,
    visibleRows,
    commitIndex,
    rowHeight,
    laneWidth,
    width,
    height,
    viewportOffset,
    pinToScrollOffset,
    fadeRightEdge,
  });

  drawInputsRef.current = {
    entries,
    laneState,
    scrollElement: scrollElementRef.current,
    virtualizer,
    visibleRows,
    commitIndex,
    rowHeight,
    laneWidth,
    width,
    height,
    viewportOffset,
    pinToScrollOffset,
    fadeRightEdge,
  };

  const scheduleRedraw = useCallback((): void => {
    if (animationFrameRef.current !== null) return;
    animationFrameRef.current = window.requestAnimationFrame(() => {
      animationFrameRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas) return;
      drawGraphCanvas(canvas, {
        ...drawInputsRef.current,
        scrollElement: scrollElementRef.current,
      });
    });
  }, [scrollElementRef]);

  useEffect(() => {
    scheduleRedraw();
  });

  useEffect(() => {
    const scrollElement = scrollElementRef.current;
    if (!scrollElement || typeof scrollElement.addEventListener !== "function") return undefined;

    const handleScroll = () => scheduleRedraw();
    scrollElement.addEventListener("scroll", handleScroll, { passive: true });

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => scheduleRedraw());
    resizeObserver?.observe(scrollElement);

    return () => {
      scrollElement.removeEventListener("scroll", handleScroll);
      resizeObserver?.disconnect();
    };
  }, [scrollElementRef, scheduleRedraw]);

  useEffect(
    () => () => {
      if (animationFrameRef.current === null) return;
      window.cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    },
    [],
  );

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{ position: "absolute", top: 0, left: 0, pointerEvents: "none", ...style }}
    />
  );
}
