import { useEffect, useMemo, useState } from "react";
import type { Anime } from "../lib/data";
import { buildTitleCollections } from "../lib/title-pools";

type MenuProps = {
  defaultLength: number | null;
  defaultSelectedAnimeIds: string[];
  titles: Anime[];
  onBack: () => void;
  onStart: (config: { length: number | null; selectedAnimeIds: string[] }) => void;
};

const PRESETS = [50, 100];

export default function Menu({
  defaultLength,
  defaultSelectedAnimeIds,
  titles,
  onBack,
  onStart,
}: MenuProps) {
  const [customInput, setCustomInput] = useState<string>(
    defaultLength && !PRESETS.includes(defaultLength)
      ? String(defaultLength)
      : ""
  );
  const [selected, setSelected] = useState<number | null>(defaultLength);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedAnimeIds, setSelectedAnimeIds] = useState<string[]>(
    defaultSelectedAnimeIds
  );

  const hasUnlimited = selected === null;
  const sortedTitles = useMemo(
    () =>
      titles
        .slice()
        .sort((left, right) =>
          left.titleRu.localeCompare(right.titleRu, "ru", { sensitivity: "base" })
        ),
    [titles]
  );
  const collections = useMemo(() => buildTitleCollections(sortedTitles), [sortedTitles]);
  const selectedAnimeSet = useMemo(() => new Set(selectedAnimeIds), [selectedAnimeIds]);
  const parsedCustom = useMemo(() => {
    const num = Number.parseInt(customInput, 10);
    return Number.isFinite(num) && num > 0 ? num : null;
  }, [customInput]);
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredTitles = useMemo(() => {
    if (!normalizedSearch) return sortedTitles;
    return sortedTitles.filter((item) =>
      item.titleRu.toLowerCase().includes(normalizedSearch)
    );
  }, [sortedTitles, normalizedSearch]);

  const canStart =
    (selected === null || (selected !== null && selected > 0)) &&
    selectedAnimeIds.length > 0;

  useEffect(() => {
    setSelected(defaultLength);
    setCustomInput(
      defaultLength && !PRESETS.includes(defaultLength) ? String(defaultLength) : ""
    );
  }, [defaultLength]);

  useEffect(() => {
    const allowed = new Set(titles.map((item) => item.id));
    const defaults = Array.from(
      new Set(defaultSelectedAnimeIds.filter((id) => allowed.has(id)))
    );
    setSelectedAnimeIds(defaults.length > 0 ? defaults : titles.map((item) => item.id));
  }, [defaultSelectedAnimeIds, titles]);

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

  function toggleTitle(id: string) {
    setSelectedAnimeIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return Array.from(next);
    });
  }

  function selectAllTitles() {
    setSelectedAnimeIds(sortedTitles.map((item) => item.id));
  }

  function clearAllTitles() {
    setSelectedAnimeIds([]);
  }

  function toggleCollection(ids: string[]) {
    if (ids.length === 0) return;
    setSelectedAnimeIds((prev) => {
      const next = new Set(prev);
      const allSelected = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (allSelected) {
          next.delete(id);
        } else {
          next.add(id);
        }
      }
      return Array.from(next);
    });
  }

  return (
    <section className="panel menu">
      <div className="menu__badge">Режим: кадр</div>
      <h1 className="title">Настройки игры</h1>
      <p className="subtitle">
        Выберите длину сессии и произведения, из которых будет собран пул
        вопросов и вариантов ответа.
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

      <div className="menu__section">
        <div className="menu__label">Набор произведений</div>
        <div className="menu__presets">
          <button type="button" className="chip" onClick={selectAllTitles}>
            Выбрать все
          </button>
          <button type="button" className="chip" onClick={clearAllTitles}>
            Снять все
          </button>
          {collections.map((collection) => {
            const selectedCount = collection.animeIds.filter((id) =>
              selectedAnimeSet.has(id)
            ).length;
            const isFull = selectedCount === collection.animeIds.length;
            const isPartial = selectedCount > 0 && !isFull;
            const className = isFull
              ? "chip chip--active"
              : isPartial
                ? "chip chip--partial"
                : "chip";
            return (
              <button
                key={collection.id}
                type="button"
                className={className}
                onClick={() => toggleCollection(collection.animeIds)}
              >
                {collection.label} ({collection.animeIds.length})
              </button>
            );
          })}
        </div>

        <div className="menu__title-controls">
          <input
            className="menu__input menu__input--search"
            placeholder="Поиск по названию"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            aria-label="Поиск произведений"
          />
          <div className="menu__hint">
            Выбрано: {selectedAnimeIds.length} из {sortedTitles.length}
          </div>
        </div>

        <div className="menu__titles" role="listbox" aria-label="Список произведений">
          {filteredTitles.map((item) => (
            <label key={item.id} className="menu__title-item">
              <input
                type="checkbox"
                checked={selectedAnimeSet.has(item.id)}
                onChange={() => toggleTitle(item.id)}
              />
              <span>{item.titleRu}</span>
            </label>
          ))}
          {filteredTitles.length === 0 && (
            <div className="menu__hint">По этому запросу ничего не найдено.</div>
          )}
        </div>
      </div>

      <div className="menu__actions">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          На главную
        </button>
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => onStart({ length: selected, selectedAnimeIds })}
          disabled={!canStart}
        >
          Начать
        </button>
      </div>
    </section>
  );
}
