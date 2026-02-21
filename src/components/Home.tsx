type HomeProps = {
  onOpenFrameMode: () => void;
  onOpenOpeningMode: () => void;
  onOpenTierList: () => void;
};

export default function Home({
  onOpenFrameMode,
  onOpenOpeningMode,
  onOpenTierList,
}: HomeProps) {
  return (
    <section className="panel home">
      <div className="menu__badge">Anime Guesser</div>
      <h1 className="title">Выберите режим игры</h1>
      <p className="subtitle">
        Два режима запуска и отдельный вход в тир-лист. Основной режим по кадрам
        уже готов, режим по опенингам пока доступен как заготовка.
      </p>

      <div className="home__modes">
        <button
          type="button"
          className="home__mode-card home__mode-card--frame"
          onClick={onOpenFrameMode}
        >
          <div className="home__mode-title">Отгадать аниме по кадру</div>
          <div className="home__mode-text">
            Полный режим: настройте пул тайтлов и начинайте сессию.
          </div>
        </button>

        <button
          type="button"
          className="home__mode-card home__mode-card--opening"
          onClick={onOpenOpeningMode}
        >
          <div className="home__mode-title">Отгадать аниме по опенингу</div>
          <div className="home__mode-text">
            Каркас маршрута готов. Игровая логика будет добавлена позже.
          </div>
        </button>
      </div>

      <div className="home__actions">
        <button type="button" className="btn btn--ghost" onClick={onOpenTierList}>
          Тир-лист
        </button>
      </div>
    </section>
  );
}

