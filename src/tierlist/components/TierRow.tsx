import { useRef } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Candidate, Tier } from "../types";
import { SortableCard } from "./SortableCard";

type TierRowProps = {
  tier: Tier;
  items: Candidate[];
  tiers: Tier[];
  size: "comfortable" | "compact";
  exportMode: boolean;
  disabled?: boolean;
  containerId: string;
  onNameChange: (tierId: string, name: string) => void;
  onColorChange: (tierId: string, color: string) => void;
  onRemoveCandidate?: (id: string) => void;
  onMoveToTier?: (candidateId: string, tierId: string) => void;
  onDelete: (tierId: string) => void;
  labels: { deleteTier: string; tierNamePlaceholder: string; dragTier: string };
};

export function TierRow({
  tier,
  items,
  tiers,
  size,
  exportMode,
  disabled,
  containerId,
  onNameChange,
  onColorChange,
  onRemoveCandidate,
  onMoveToTier,
  onDelete,
  labels,
}: TierRowProps) {
  const colorInputRef = useRef<HTMLInputElement | null>(null);
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    isDragging,
  } = useSortable({
    id: tier.id,
    data: { type: "tier" },
    disabled,
  });

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: containerId,
    data: { type: "container" },
    disabled,
  });

  const setCombinedRef = (node: HTMLDivElement | null) => {
    setNodeRef(node);
    setDropRef(node);
  };

  const style = {
    transform: CSS.Transform.toString(transform),
    transition: undefined,
    opacity: isDragging ? 0.66 : 1,
    willChange: isDragging ? "transform" : undefined,
  };

  return (
    <div
      ref={setCombinedRef}
      style={style}
      className={`tier-panel tierlist-row ${isOver ? "tierlist-row--over" : ""}`}
    >
      <div className="tierlist-row__head">
        {exportMode ? (
          <span className="tierlist-row__color" style={{ backgroundColor: tier.color }} />
        ) : (
          <>
            <button
              type="button"
              onClick={() => colorInputRef.current?.click()}
              className="tierlist-row__color tierlist-row__color-btn"
              style={{ backgroundColor: tier.color }}
              aria-label="Change color"
            />
            <input
              ref={colorInputRef}
              type="color"
              value={tier.color}
              onChange={(event) => onColorChange(tier.id, event.target.value)}
              className="sr-only"
            />
          </>
        )}
        {exportMode ? (
          <span className="tierlist-row__name-static">{tier.name}</span>
        ) : (
          <input
            value={tier.name}
            onChange={(event) => onNameChange(tier.id, event.target.value)}
            placeholder={labels.tierNamePlaceholder}
            className="tierlist-row__name"
          />
        )}
        {!exportMode ? (
          <div className="tierlist-row__actions">
            <button
              type="button"
              onClick={() => onDelete(tier.id)}
              className="tierlist-icon-btn"
              aria-label={labels.deleteTier}
              title={labels.deleteTier}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="tierlist-icon"
              >
                <polyline points="3 6 5 6 21 6" />
                <path d="M8 6V4h8v2" />
                <path d="M19 6l-1 14H6L5 6" />
                <line x1="10" y1="11" x2="10" y2="17" />
                <line x1="14" y1="11" x2="14" y2="17" />
              </svg>
            </button>
            <button
              type="button"
              ref={setActivatorNodeRef}
              {...attributes}
              {...listeners}
              className="tier-drag-handle"
              aria-label={labels.dragTier}
              title={labels.dragTier}
            >
              <span className="tier-dots">
                {Array.from({ length: 8 }).map((_, index) => (
                  <span key={index} className="tier-dot" />
                ))}
              </span>
            </button>
          </div>
        ) : null}
      </div>
      <SortableContext items={items.map((candidate) => candidate.id)} strategy={rectSortingStrategy}>
        <div className="grid-cards tierlist-cards" data-size={size} data-export={exportMode ? "true" : "false"}>
          {items.map((candidate) => (
            <SortableCard
              key={candidate.id}
              candidate={candidate}
              containerId={containerId}
              exportMode={exportMode}
              disabled={disabled}
              onRemove={onRemoveCandidate}
              tiers={tiers}
              currentTierId={tier.id}
              onMoveToTier={onMoveToTier}
            />
          ))}
        </div>
      </SortableContext>
    </div>
  );
}
