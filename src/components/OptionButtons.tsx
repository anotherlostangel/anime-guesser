import type { Anime } from "../lib/data";
import { i18n, interpolate } from "../lib/i18n";

type OptionButtonsProps = {
  options: Anime[];
  onSelect: (animeId: string) => void;
  disabled: boolean;
  selectedId: string | null;
  selectedIsCorrect: boolean | null;
  showResult: boolean;
};

export default function OptionButtons({
  options,
  onSelect,
  disabled,
  selectedId,
  selectedIsCorrect,
  showResult,
}: OptionButtonsProps) {
  const t = i18n.game;

  return (
    <div className="options">
      {options.map((option, index) => {
        const isSelected = selectedId === option.id;
        const state =
          showResult && isSelected
            ? selectedIsCorrect
              ? "correct"
              : "wrong"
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
            <span className="option__title">{option.titleRu}</span>
          </button>
        );
      })}
    </div>
  );
}
