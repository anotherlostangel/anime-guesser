import { i18n, interpolate } from "../lib/i18n";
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
  const t = i18n.results;
  const common = i18n.common;

  const avgLabel =
    answered > 0
      ? interpolate(t.avgSeconds, {
          seconds: (averageAnswerMs / 1000).toFixed(2),
        })
      : t.emptyValue;

  return (
    <section className="panel results">
      <div className="results__badge">
        {endedBy === "completed" ? t.completedBadge : t.exitBadge}
      </div>
      <h1 className="title">{t.title}</h1>
      <div className="results__grid">
        <div className="results__item">
          <div className="results__label">{t.questions}</div>
          <div className="results__value">{answered}</div>
        </div>
        <div className="results__item">
          <div className="results__label">{t.score}</div>
          <div className="results__value">{score}</div>
        </div>
        <div className="results__item">
          <div className="results__label">{t.currentStreak}</div>
          <div className="results__value">{streak}</div>
        </div>
        <div className="results__item">
          <div className="results__label">{t.maxStreak}</div>
          <div className="results__value">{maxStreak}</div>
        </div>
        <div className="results__item">
          <div className="results__label">{t.correctAnswers}</div>
          <div className="results__value">{correct}</div>
        </div>
        <div className="results__item">
          <div className="results__label">{t.wrongAnswers}</div>
          <div className="results__value">{wrong}</div>
        </div>
        <div className="results__item">
          <div className="results__label">{t.averageTime}</div>
          <div className="results__value">{avgLabel}</div>
        </div>
        <div className="results__item results__item--wide">
          <div className="results__label">{t.accuracy}</div>
          <div className="results__value">{accuracy}%</div>
        </div>
      </div>

      {recentAnswers.length > 0 && (
        <div className="results__recent">
          <div className="results__recent-title">{t.recentAnswers}</div>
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
                    {answer.isCorrect ? t.answerCorrect : t.answerWrong}
                  </span>
                  <span className="results__recent-correct">{answer.correctTitle}</span>
                </li>
              ))}
          </ul>
        </div>
      )}

      <div className="results__actions">
        <button type="button" className="btn" onClick={onMenu}>
          {common.home}
        </button>
        <button type="button" className="btn btn--primary" onClick={onReplay}>
          {t.replayButton}
        </button>
      </div>
    </section>
  );
}
