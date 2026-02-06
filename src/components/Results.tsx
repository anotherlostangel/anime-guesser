type ResultsProps = {
  score: number;
  streak: number;
  answered: number;
  correct: number;
  accuracy: number;
  onMenu: () => void;
  onReplay: () => void;
};

export default function Results({
  score,
  streak,
  answered,
  correct,
  accuracy,
  onMenu,
  onReplay,
}: ResultsProps) {
  return (
    <section className="panel results">
      <div className="results__badge">Сессия завершена</div>
      <h1 className="title">Итоги</h1>
      <div className="results__grid">
        <div className="results__item">
          <div className="results__label">Счет</div>
          <div className="results__value">{score}</div>
        </div>
        <div className="results__item">
          <div className="results__label">Серия</div>
          <div className="results__value">{streak}</div>
        </div>
        <div className="results__item">
          <div className="results__label">Всего ответов</div>
          <div className="results__value">{answered}</div>
        </div>
        <div className="results__item">
          <div className="results__label">Верных ответов</div>
          <div className="results__value">{correct}</div>
        </div>
        <div className="results__item results__item--wide">
          <div className="results__label">Точность</div>
          <div className="results__value">{accuracy}%</div>
        </div>
      </div>

      <div className="results__actions">
        <button type="button" className="btn" onClick={onMenu}>
          В меню
        </button>
        <button type="button" className="btn btn--primary" onClick={onReplay}>
          Играть снова
        </button>
      </div>
    </section>
  );
}
