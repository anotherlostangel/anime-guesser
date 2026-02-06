import { useMemo, useState } from "react";

type MenuProps = {
  defaultLength: number | null;
  onStart: (length: number | null) => void;
};

const PRESETS = [50, 100];

export default function Menu({ defaultLength, onStart }: MenuProps) {
  const [customInput, setCustomInput] = useState<string>(
    defaultLength && !PRESETS.includes(defaultLength)
      ? String(defaultLength)
      : ""
  );
  const [selected, setSelected] = useState<number | null>(defaultLength);

  const hasUnlimited = selected === null;
  const parsedCustom = useMemo(() => {
    const num = Number.parseInt(customInput, 10);
    return Number.isFinite(num) && num > 0 ? num : null;
  }, [customInput]);

  const canStart = selected === null || (selected !== null && selected > 0);

  function handlePreset(value: number) {
    setSelected(value);
    setCustomInput("");
  }

  function handleCustomChange(value: string) {
    setCustomInput(value);
    if (value.trim().length === 0) return;
    const next = Number.parseInt(value, 10);
    if (Number.isFinite(next) && next > 0) {
      setSelected(next);
    }
  }

  function handleUnlimited() {
    setSelected(null);
    setCustomInput("");
  }

  return (
    <section className="panel menu">
      <div className="menu__badge">Anime Frame Guesser</div>
      <h1 className="title">Угадай аниме по кадру</h1>
      <p className="subtitle">
        Сначала показан только кадр. Нажмите «Показать варианты», выберите
        ответ и набирайте серию.
      </p>

      <div className="menu__section">
        <div className="menu__label">Сколько карточек в игре</div>
        <div className="menu__presets">
          <div className="menu__input-wrap">
            <input
              id="custom-count"
              className="menu__input menu__input--inline"
              inputMode="numeric"
              placeholder="30"
              value={customInput}
              onChange={(event) => handleCustomChange(event.target.value)}
              aria-label="Свое значение количества карточек"
            />
          </div>
          {PRESETS.map((value) => (
            <button
              key={value}
              type="button"
              className={
                selected === value ? "chip chip--active" : "chip"
              }
              onClick={() => handlePreset(value)}
            >
              {value}
            </button>
          ))}
          <button
            type="button"
            className={hasUnlimited ? "chip chip--active" : "chip"}
            onClick={handleUnlimited}
          >
            Без лимита
          </button>
        </div>
        {customInput.length > 0 && !parsedCustom && (
          <div className="menu__hint">Введите число больше нуля.</div>
        )}
      </div>

      <button
        type="button"
        className="btn btn--primary"
        onClick={() => onStart(selected)}
        disabled={!canStart}
      >
        Начать
      </button>
    </section>
  );
}
