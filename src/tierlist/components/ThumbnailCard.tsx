import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import type { Candidate, Tier } from "../types";
import { useLongPress } from "../lib/useLongPress";

type ThumbnailCardProps = {
  candidate: Candidate;
  enableOpen: boolean;
  showRemove?: boolean;
  onRemove?: (id: string) => void;
  showTierPicker?: boolean;
  tiers?: Tier[];
  currentTierId?: string | null;
  onMoveToTier?: (candidateId: string, tierId: string) => void;
};

const PLACEHOLDER =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='400' height='400' viewBox='0 0 400 400'><rect width='400' height='400' fill='%231a1a1a'/><path d='M0 280 L400 120' stroke='%232a2a2a' stroke-width='12'/></svg>";

export const ThumbnailCard = memo(function ThumbnailCard({
  candidate,
  enableOpen,
  showRemove,
  onRemove,
  showTierPicker,
  tiers,
  currentTierId,
  onMoveToTier,
}: ThumbnailCardProps) {
  const [src, setSrc] = useState(candidate.coverUrl ?? candidate.coverFallbackUrl ?? PLACEHOLDER);
  const [isTierMenuOpen, setIsTierMenuOpen] = useState(false);
  const tierMenuRef = useRef<HTMLDivElement | null>(null);
  const tierOptions = tiers ?? [];
  const canPickTier = Boolean(showTierPicker && onMoveToTier && tierOptions.length > 0);

  useEffect(() => {
    setSrc(candidate.coverUrl ?? candidate.coverFallbackUrl ?? PLACEHOLDER);
  }, [candidate.coverFallbackUrl, candidate.coverUrl]);

  const openSource = useCallback(() => {
    if (!enableOpen || !candidate.sourceUrl) return;
    window.open(candidate.sourceUrl, "_blank", "noopener,noreferrer");
  }, [candidate.sourceUrl, enableOpen]);
  const longPressHandlers = useLongPress(openSource, { delay: 500 });

  const handleRemove = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      onRemove?.(candidate.id);
    },
    [candidate.id, onRemove]
  );

  const handleTierMenuToggle = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (!canPickTier) {
        return;
      }
      setIsTierMenuOpen((prev) => !prev);
    },
    [canPickTier]
  );

  const handleTierPick = useCallback(
    (event: MouseEvent<HTMLButtonElement>, tierId: string) => {
      event.preventDefault();
      event.stopPropagation();
      onMoveToTier?.(candidate.id, tierId);
      setIsTierMenuOpen(false);
    },
    [candidate.id, onMoveToTier]
  );

  useEffect(() => {
    if (!isTierMenuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target || tierMenuRef.current?.contains(target)) {
        return;
      }
      setIsTierMenuOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [isTierMenuOpen]);

  useEffect(() => {
    if (!canPickTier && isTierMenuOpen) {
      setIsTierMenuOpen(false);
    }
  }, [canPickTier, isTierMenuOpen]);

  return (
    <div
      className="thumb-card tierlist-card"
      onDoubleClick={enableOpen ? openSource : undefined}
      {...(enableOpen ? longPressHandlers : {})}
    >
      {showRemove ? (
        <button
          type="button"
          onClick={handleRemove}
          onPointerDown={(event) => event.stopPropagation()}
          className="tierlist-card__remove"
          aria-label="Remove"
        >
          x
        </button>
      ) : null}
      {canPickTier ? (
        <div className="tierlist-card__tier-wrap">
          <div
            ref={tierMenuRef}
            className="tierlist-card__tier-picker"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={handleTierMenuToggle}
              onPointerDown={(event) => event.stopPropagation()}
              className="tierlist-card__tier-toggle"
              aria-label="Move to tier"
              aria-haspopup="menu"
              aria-expanded={isTierMenuOpen}
              title="Move to tier"
            >
              +
            </button>
            {isTierMenuOpen ? (
              <div role="menu" className="tierlist-card__tier-menu">
                {tierOptions.map((tier) => {
                  const isCurrent = tier.id === currentTierId;
                  return (
                    <button
                      key={tier.id}
                      type="button"
                      onClick={(event) => handleTierPick(event, tier.id)}
                      onPointerDown={(event) => event.stopPropagation()}
                      className={`tierlist-card__tier-item ${isCurrent ? "is-active" : ""}`}
                      role="menuitem"
                      disabled={isCurrent}
                      title={tier.name}
                    >
                      <span
                        className="tierlist-card__tier-dot"
                        style={{ backgroundColor: tier.color }}
                      />
                      <span className="tierlist-card__tier-name">{tier.name || "Tier"}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="tierlist-card__media">
        <img
          src={src}
          alt={candidate.title ?? ""}
          className="tierlist-card__img"
          loading="lazy"
          decoding="async"
          crossOrigin="anonymous"
          onError={() => {
            if (candidate.coverFallbackUrl && src !== candidate.coverFallbackUrl) {
              setSrc(candidate.coverFallbackUrl);
              return;
            }
            if (src !== PLACEHOLDER) {
              setSrc(PLACEHOLDER);
            }
          }}
          draggable={false}
        />
      </div>
    </div>
  );
});
