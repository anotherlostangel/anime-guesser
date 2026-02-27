import { memo } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Candidate, Tier } from "../types";
import { ThumbnailCard } from "./ThumbnailCard";

type SortableCardProps = {
  candidate: Candidate;
  containerId: string;
  exportMode: boolean;
  disabled?: boolean;
  onRemove?: (id: string) => void;
  tiers?: Tier[];
  currentTierId?: string | null;
  onMoveToTier?: (candidateId: string, tierId: string) => void;
};

export const SortableCard = memo(function SortableCard({
  candidate,
  containerId,
  exportMode,
  disabled,
  onRemove,
  tiers,
  currentTierId,
  onMoveToTier,
}: SortableCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({
    id: candidate.id,
    data: { type: "item", containerId },
    disabled,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition: undefined,
    opacity: isDragging ? 0.48 : 1,
    willChange: isDragging ? "transform" : undefined,
  };

  return (
    <div ref={setNodeRef} style={style} className="touch-none" {...attributes} {...listeners}>
      <ThumbnailCard
        candidate={candidate}
        enableOpen={!exportMode}
        showRemove={!exportMode}
        onRemove={onRemove}
        showTierPicker={!exportMode}
        tiers={tiers}
        currentTierId={currentTierId}
        onMoveToTier={onMoveToTier}
      />
    </div>
  );
});
