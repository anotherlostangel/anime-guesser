import { useEffect, useRef } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy } from "@dnd-kit/sortable";
import type { Candidate, Tier } from "../types";
import { SortableCard } from "./SortableCard";

type UnrankedSectionProps = {
  items: Candidate[];
  totalCount: number;
  size: "comfortable" | "compact";
  exportMode: boolean;
  disabled?: boolean;
  disableScroll?: boolean;
  containerId: string;
  label: string;
  onRemoveCandidate?: (id: string) => void;
  tiers?: Tier[];
  onMoveToTier?: (candidateId: string, tierId: string) => void;
};

export function UnrankedSection({
  items,
  totalCount,
  size,
  exportMode,
  disabled,
  disableScroll,
  containerId,
  label,
  onRemoveCandidate,
  tiers,
  onMoveToTier,
}: UnrankedSectionProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: containerId,
    data: { type: "container" },
    disabled,
  });
  const gridRef = useRef<HTMLDivElement | null>(null);
  const maxHeightRef = useRef<number | null>(null);

  useEffect(() => {
    if (exportMode) {
      if (gridRef.current) {
        gridRef.current.style.maxHeight = "";
      }
      maxHeightRef.current = null;
      return;
    }
    if (disableScroll) {
      return;
    }
    const grid = gridRef.current;
    if (!grid || typeof ResizeObserver === "undefined") {
      return;
    }

    const update = () => {
      const style = window.getComputedStyle(grid);
      const columns = style.gridTemplateColumns.split(" ").filter(Boolean);
      const columnWidth = parseFloat(columns[0] ?? "0");
      const rowGap = parseFloat(style.rowGap || style.gap || "0");
      if (!Number.isFinite(columnWidth) || columnWidth <= 0) {
        return;
      }
      const rows = 2;
      const nextHeight = columnWidth * rows + rowGap * (rows - 1);
      const roundedHeight = Math.ceil(nextHeight);
      if (maxHeightRef.current === roundedHeight) {
        return;
      }
      maxHeightRef.current = roundedHeight;
      grid.style.maxHeight = `${roundedHeight}px`;
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [disableScroll, exportMode, size]);

  return (
    <div
      ref={setNodeRef}
      className={`tier-panel tierlist-unranked ${isOver ? "tierlist-row--over" : ""}`}
    >
      <div className="tierlist-unranked__head">
        <span className="tierlist-unranked__label">{label}</span>
        {!exportMode ? <span className="tierlist-badge">{totalCount}</span> : null}
      </div>
      <SortableContext items={items.map((candidate) => candidate.id)} strategy={rectSortingStrategy}>
        <div
          ref={gridRef}
          className={`grid-cards tierlist-cards ${
            !exportMode ? (disableScroll ? "overflow-y-hidden" : "overflow-y-auto") : ""
          }`}
          data-size={size}
          data-export={exportMode ? "true" : "false"}
          data-dnd-scroll="cards"
        >
          {items.map((candidate) => (
            <SortableCard
              key={candidate.id}
              candidate={candidate}
              containerId={containerId}
              exportMode={exportMode}
              disabled={disabled}
              onRemove={onRemoveCandidate}
              tiers={tiers}
              currentTierId={null}
              onMoveToTier={onMoveToTier}
            />
          ))}
        </div>
      </SortableContext>
    </div>
  );
}
