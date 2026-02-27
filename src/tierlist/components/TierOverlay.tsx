import type { Tier } from "../types";

type TierOverlayProps = {
  tier: Tier;
  size: "comfortable" | "compact";
};

export function TierOverlay({ tier, size }: TierOverlayProps) {
  return (
    <div className="tier-panel tierlist-row">
      <div className="tierlist-row__head">
        <span className="tierlist-row__color" style={{ backgroundColor: tier.color }} />
        <span className="tierlist-row__name-static">{tier.name}</span>
        <div className="tierlist-row__actions" aria-hidden="true">
          <span className="tier-drag-handle">
            <span className="tier-dots">
              {Array.from({ length: 8 }).map((_, index) => (
                <span key={index} className="tier-dot" />
              ))}
            </span>
          </span>
        </div>
      </div>
      <div className="grid-cards tierlist-cards" data-size={size} data-export="false" />
    </div>
  );
}
