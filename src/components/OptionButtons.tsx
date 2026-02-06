import type { Anime } from "../lib/data";

type OptionButtonsProps = {
  options: Anime[];
  onSelect: (animeId: string) => void;
  disabled: boolean;
  selectedId: string | null;
  correctId: string;
  showResult: boolean;
};

export default function OptionButtons({
  options,
  onSelect,
  disabled,
  selectedId,
  correctId,
  showResult,
}: OptionButtonsProps) {
  return (
    <div className="options">
      {options.map((option, index) => {
        const isSelected = selectedId === option.id;
        const isCorrect = option.id === correctId;
        const selectedIsCorrect = selectedId === correctId;
        const state = showResult
          ? selectedIsCorrect
            ? isCorrect
              ? "correct"
              : "idle"
            : isCorrect
            ? "correct"
            : isSelected
            ? "wrong"
            : "idle"
          : "idle";

        return (
          <button
            key={option.id}
            type="button"
            className={`option option--${state}`}
            disabled={disabled}
            onClick={() => onSelect(option.id)}
            aria-label={`Вариант ${index + 1}: ${option.titleRu}`}
          >
            <span className="option__title">{option.titleRu}</span>
          </button>
        );
      })}
    </div>
  );
}
