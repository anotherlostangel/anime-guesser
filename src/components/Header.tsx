import { i18n } from "../lib/i18n";

const STREAK_VISIBLE_THRESHOLD = 3;

type HeaderProps = {
  score: number;
  answered: number;
  accuracy: number;
  sessionLength: number | null;
  streak?: number;
};

export default function Header({
  score,
  answered,
  accuracy,
  sessionLength,
  streak = 0,
}: HeaderProps) {
  const t = i18n.header;
  const showStreak = streak >= STREAK_VISIBLE_THRESHOLD;

  return (
    <header className="hud">
      <div className="hud__item">
        <span className="hud__label">{t.score}</span>
        <span className="hud__value">{score}</span>
      </div>
      <div className="hud__item">
        <span className="hud__label">{t.answered}</span>
        <span className="hud__value">
          {answered}
          {sessionLength ? ` / ${sessionLength}` : ""}
        </span>
      </div>
      <div className="hud__item">
        <span className="hud__label">{t.accuracy}</span>
        <span className="hud__value">{accuracy}%</span>
      </div>
      {showStreak && (
        <div
          className="hud__item hud__item--streak"
          aria-label={`Серия из ${streak} правильных ответов`}
        >
          <span className="hud__streak-icon" aria-hidden="true">🔥</span>
          <span className="hud__value hud__value--streak">{streak}</span>
        </div>
      )}
    </header>
  );
}
