import { i18n } from "../lib/i18n";

type HeaderProps = {
  score: number;
  answered: number;
  accuracy: number;
  sessionLength: number | null;
};

export default function Header({
  score,
  answered,
  accuracy,
  sessionLength,
}: HeaderProps) {
  const t = i18n.header;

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
    </header>
  );
}
