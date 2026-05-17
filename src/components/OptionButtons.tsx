import type { Anime } from "../lib/data";
import { i18n, interpolate } from "../lib/i18n";

type OptionButtonsProps = {
  options: Anime[];
  onSelect: (animeId: string) => void;
  disabled: boolean;
  selectedId: string | null;
  selectedIsCorrect: boolean | null;
  revealCorrectId?: string | null;
  showResult: boolean;
};

export default function OptionButtons({
  options,
  onSelect,
  disabled,
  selectedId,
  selectedIsCorrect,
  revealCorrectId = null,
  showResult,
}: OptionButtonsProps) {
  const t = i18n.game;

  return (
    <div className="options">
      {options.map((option, index) => {
        const isSelected = selectedId === option.id;
        const isRevealedCorrect = revealCorrectId === option.id;
        const state =
          !showResult
            ? "idle"
            : isSelected
              ? selectedIsCorrect
                ? "correct"
                : "wrong"
              : isRevealedCorrect
                ? "correct"
                : "idle";

        return (
          <button
            key={option.id}
            type="button"
            className={`option option--${state}`}
            disabled={disabled}
            onClick={() => onSelect(option.id)}
            aria-label={interpolate(t.optionAria, {
              index: index + 1,
            })}
          >
            {index < 4 && <span className="option__hotkey" aria-hidden="true">{index + 1}</span>}
            <span className="option__title">{option.titleRu}</span>
          </button>
        );
      })}
    </div>
  );
}
