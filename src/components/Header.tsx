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
  return (
    <header className="hud">
      <div className="hud__item">
        <span className="hud__label">Счет</span>
        <span className="hud__value">{score}</span>
      </div>
      <div className="hud__item">
        <span className="hud__label">Отвечено</span>
        <span className="hud__value">
          {answered}
          {sessionLength ? ` / ${sessionLength}` : ""}
        </span>
      </div>
      <div className="hud__item">
        <span className="hud__label">Точность</span>
        <span className="hud__value">{accuracy}%</span>
      </div>
    </header>
  );
}
