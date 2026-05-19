import { i18n } from "../lib/i18n";

type HomeProps = {
  onOpenFrameMode: () => void;
  onOpenOpeningMode: () => void;
  onOpenCharacterMode: () => void;
  onOpenTierList: () => void;
  onOpenMultiplayer: () => void;
};

type ModeCard = {
  key: string;
  title: string;
  description?: string;
  meta: string;
  className: string;
  onClick: () => void;
};

export default function Home({
  onOpenFrameMode,
  onOpenOpeningMode,
  onOpenCharacterMode,
  onOpenTierList,
  onOpenMultiplayer,
}: HomeProps) {
  const t = i18n.home;
  const modes: ModeCard[] = [
    {
      key: "frame",
      title: t.frameTitle,
      description: t.frameDescription,
      meta: "Соло",
      className: "home__mode-card home__mode-card--frame",
      onClick: onOpenFrameMode,
    },
    {
      key: "opening",
      title: t.openingTitle,
      description: t.openingDescription,
      meta: "Соло",
      className: "home__mode-card home__mode-card--opening",
      onClick: onOpenOpeningMode,
    },
    {
      key: "character",
      title: "Угадай по персонажу",
      description: "Имя персонажа и 4 варианта аниме.",
      meta: "Соло",
      className: "home__mode-card home__mode-card--character",
      onClick: onOpenCharacterMode,
    },
    {
      key: "multi",
      title: t.multiplayerTitle,
      description: t.multiplayerDescription,
      meta: "Онлайн",
      className: "home__mode-card home__mode-card--multi",
      onClick: onOpenMultiplayer,
    },
    {
      key: "tier",
      title: t.tierListTitle,
      description: t.tierListDescription,
      meta: "Редактор",
      className: "home__mode-card home__mode-card--tier",
      onClick: onOpenTierList,
    },
  ];

  return (
    <section className="panel home">
      <div className="menu__badge">{t.badge}</div>
      <h1 className="title">{t.title}</h1>

      <div className="home__modes">
        {modes.map((mode) => (
          <button
            key={mode.key}
            type="button"
            className={mode.className}
            onClick={mode.onClick}
          >
            <div className="home__mode-head">
              <span className="home__mode-meta">{mode.meta}</span>
              <span className="home__mode-arrow">Открыть</span>
            </div>
            <div className="home__mode-title">{mode.title}</div>
            {mode.description && <div className="home__mode-text">{mode.description}</div>}
          </button>
        ))}
      </div>
    </section>
  );
}
