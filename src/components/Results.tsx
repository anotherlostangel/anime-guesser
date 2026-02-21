import type { SessionAnswerRecord, SessionEndReason } from "../lib/session-stats";

type ResultsProps = {
  score: number;
  streak: number;
  maxStreak: number;
  answered: number;
  correct: number;
  wrong: number;
  accuracy: number;
  averageAnswerMs: number;
  recentAnswers: SessionAnswerRecord[];
  endedBy: SessionEndReason;
  onMenu: () => void;
  onReplay: () => void;
};

export default function Results({
  score,
  streak,
  maxStreak,
  answered,
  correct,
  wrong,
  accuracy,
  averageAnswerMs,
  recentAnswers,
  endedBy,
  onMenu,
  onReplay,
}: ResultsProps) {
  const avgLabel =
    answered > 0 ? `${(averageAnswerMs / 1000).toFixed(2)} сек` : "—";

  return (
    <section className="panel results">
      <div className="results__badge">
        {endedBy === "completed" ? "Сессия завершена" : "Сессия остановлена"}
      </div>
      <h1 className="title">Итоги</h1>
      <div className="results__grid">
        <div className="results__item">
          <div className="results__label">Вопросов</div>
          <div className="results__value">{answered}</div>
        </div>
        <div className="results__item">
          <div className="results__label">Счет</div>
          <div className="results__value">{score}</div>
        </div>
        <div className="results__item">
          <div className="results__label">Текущая серия</div>
          <div className="results__value">{streak}</div>
        </div>
        <div className="results__item">
          <div className="results__label">Макс. серия</div>
          <div className="results__value">{maxStreak}</div>
        </div>
        <div className="results__item">
          <div className="results__label">Верных ответов</div>
          <div className="results__value">{correct}</div>
        </div>
        <div className="results__item">
          <div className="results__label">Ошибок</div>
          <div className="results__value">{wrong}</div>
        </div>
        <div className="results__item">
          <div className="results__label">Среднее время</div>
          <div className="results__value">{avgLabel}</div>
        </div>
        <div className="results__item results__item--wide">
          <div className="results__label">Точность</div>
          <div className="results__value">{accuracy}%</div>
        </div>
      </div>

      {recentAnswers.length > 0 && (
        <div className="results__recent">
          <div className="results__recent-title">Последние ответы</div>
          <ul className="results__recent-list">
            {recentAnswers
              .slice()
              .reverse()
              .map((answer) => (
                <li key={answer.questionId} className="results__recent-item">
                  <span
                    className={
                      answer.isCorrect
                        ? "results__recent-status results__recent-status--ok"
                        : "results__recent-status results__recent-status--bad"
                    }
                  >
                    {answer.isCorrect ? "Верно" : "Ошибка"}
                  </span>
                  <span className="results__recent-correct">{answer.correctTitle}</span>
                </li>
              ))}
          </ul>
        </div>
      )}

      <div className="results__actions">
        <button type="button" className="btn" onClick={onMenu}>
          На главную
        </button>
        <button type="button" className="btn btn--primary" onClick={onReplay}>
          Играть снова
        </button>
      </div>
    </section>
  );
}
