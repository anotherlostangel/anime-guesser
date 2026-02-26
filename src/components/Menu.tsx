import { useEffect, useMemo, useState } from "react";
import type { Anime } from "../lib/data";
import { i18n, interpolate } from "../lib/i18n";
import {
  QUICK_FRAME_DEFAULT_DURATION_MS,
  QUICK_FRAME_MAX_DURATION_MS,
  QUICK_FRAME_MIN_DURATION_MS,
  clampQuickFrameDurationMs,
} from "../lib/quick-frame-mode";

type MenuProps = {
  defaultLength: number | null;
  defaultSelectedAnimeIds: string[];
  defaultQuickFrameMode: boolean;
  defaultQuickFrameDurationMs: number;
  titles: Anime[];
  onBack: () => void;
  onStart: (config: {
    length: number | null;
    selectedAnimeIds: string[];
    quickFrameMode: boolean;
    quickFrameDurationMs: number;
  }) => void;
};

const PRESETS = [50, 100];

export default function Menu({
  defaultLength,
  defaultSelectedAnimeIds,
  defaultQuickFrameMode,
  defaultQuickFrameDurationMs,
  titles,
  onBack,
  onStart,
}: MenuProps) {
  const t = i18n.menu;
  const common = i18n.common;

  const [customInput, setCustomInput] = useState<string>(
    defaultLength && !PRESETS.includes(defaultLength)
      ? String(defaultLength)
      : ""
  );
  const [selected, setSelected] = useState<number | null>(defaultLength);
  const [selectedAnimeIds, setSelectedAnimeIds] = useState<string[]>(
    defaultSelectedAnimeIds
  );
  const [quickFrameMode, setQuickFrameMode] = useState<boolean>(
    defaultQuickFrameMode
  );
  const [quickFrameDurationMs, setQuickFrameDurationMs] = useState<number>(
    clampQuickFrameDurationMs(
      defaultQuickFrameDurationMs,
      QUICK_FRAME_DEFAULT_DURATION_MS
    )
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
  const selectedAnimeSet = useMemo(() => new Set(selectedAnimeIds), [selectedAnimeIds]);
  const parsedCustom = useMemo(() => {
    const num = Number.parseInt(customInput, 10);
    return Number.isFinite(num) && num > 0 ? num : null;
  }, [customInput]);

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

  useEffect(() => {
    setQuickFrameMode(defaultQuickFrameMode);
  }, [defaultQuickFrameMode]);

  useEffect(() => {
    setQuickFrameDurationMs(
      clampQuickFrameDurationMs(
        defaultQuickFrameDurationMs,
        QUICK_FRAME_DEFAULT_DURATION_MS
      )
    );
  }, [defaultQuickFrameDurationMs]);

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

  return (
    <section className="panel menu">
      <div className="menu__badge">{t.badge}</div>
      <h1 className="title">{t.title}</h1>
      <p className="subtitle">{t.subtitle}</p>

      <div className="menu__section">
        <div className="menu__label">{t.cardsCountLabel}</div>
        <div className="menu__presets">
          <div className="menu__input-wrap">
            <input
              id="custom-count"
              className="menu__input menu__input--inline"
              inputMode="numeric"
              placeholder="30"
              value={customInput}
              onChange={(event) => handleCustomChange(event.target.value)}
              aria-label={t.customCountAria}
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
            {t.unlimited}
          </button>
        </div>
        {customInput.length > 0 && !parsedCustom && (
          <div className="menu__hint">{t.customValueInvalid}</div>
        )}
      </div>

      <div className="menu__section">
        <div className="menu__label">{t.titlePoolLabel}</div>
        <div className="menu__presets">
          <button type="button" className="chip" onClick={selectAllTitles}>
            {t.selectAll}
          </button>
          <button type="button" className="chip" onClick={clearAllTitles}>
            {t.clearAll}
          </button>
        </div>

        <div className="menu__hint">
          {interpolate(t.selectedCount, {
            selected: selectedAnimeIds.length,
            total: sortedTitles.length,
          })}
        </div>

        <div className="menu__titles" role="listbox" aria-label={t.titlesListAria}>
          {sortedTitles.map((item) => (
            <label key={item.id} className="menu__title-item">
              <input
                type="checkbox"
                checked={selectedAnimeSet.has(item.id)}
                onChange={() => toggleTitle(item.id)}
              />
              <span>{item.titleRu}</span>
            </label>
          ))}
          {sortedTitles.length === 0 && (
            <div className="menu__hint">{t.nothingFound}</div>
          )}
        </div>
      </div>

      <div className="menu__section">
        <div className="menu__label">{t.quickFrameModeLabel}</div>
        <label className="menu__title-item">
          <input
            type="checkbox"
            checked={quickFrameMode}
            onChange={(event) => setQuickFrameMode(event.target.checked)}
          />
          <span>{t.quickFrameModeToggle}</span>
        </label>
        <div className="menu__presets">
          <div className="menu__input-wrap">
            <input
              type="number"
              min={QUICK_FRAME_MIN_DURATION_MS}
              max={QUICK_FRAME_MAX_DURATION_MS}
              step={10}
              className="menu__input menu__input--inline"
              value={quickFrameDurationMs}
              onChange={(event) =>
                setQuickFrameDurationMs(
                  clampQuickFrameDurationMs(
                    event.target.value,
                    quickFrameDurationMs
                  )
                )
              }
              disabled={!quickFrameMode}
              aria-label={t.quickFrameDurationLabel}
            />
          </div>
          {[250, 350, 500].map((preset) => (
            <button
              key={`single-quick-frame-${preset}`}
              type="button"
              className="chip"
              onClick={() => setQuickFrameDurationMs(preset)}
              disabled={!quickFrameMode}
            >
              {`${preset}${t.quickFrameDurationSuffix}`}
            </button>
          ))}
        </div>
        <div className="menu__hint">
          {interpolate(t.quickFrameModeHint, {
            ms: quickFrameDurationMs,
          })}
        </div>
      </div>

      <div className="menu__actions">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          {common.home}
        </button>
        <button
          type="button"
          className="btn btn--primary"
          onClick={() =>
            onStart({
              length: selected,
              selectedAnimeIds,
              quickFrameMode,
              quickFrameDurationMs,
            })
          }
          disabled={!canStart}
        >
          {t.startButton}
        </button>
      </div>
    </section>
  );
}
