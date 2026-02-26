import { i18n } from "../lib/i18n";

type HomeProps = {
  onOpenFrameMode: () => void;
  onOpenOpeningMode: () => void;
  onOpenTierList: () => void;
  onOpenMultiplayer: () => void;
};

export default function Home({
  onOpenFrameMode,
  onOpenOpeningMode,
  onOpenTierList,
  onOpenMultiplayer,
}: HomeProps) {
  const t = i18n.home;

  return (
    <section className="panel home">
      <div className="menu__badge">{t.badge}</div>
      <h1 className="title">{t.title}</h1>
      <p className="subtitle">{t.subtitle}</p>

      <div className="home__modes">
        <button
          type="button"
          className="home__mode-card home__mode-card--frame"
          onClick={onOpenFrameMode}
        >
          <div className="home__mode-title">{t.frameTitle}</div>
          <div className="home__mode-text">{t.frameDescription}</div>
        </button>

        <button
          type="button"
          className="home__mode-card home__mode-card--opening"
          onClick={onOpenOpeningMode}
        >
          <div className="home__mode-title">{t.openingTitle}</div>
          <div className="home__mode-text">{t.openingDescription}</div>
        </button>

        <button
          type="button"
          className="home__mode-card home__mode-card--multi"
          onClick={onOpenMultiplayer}
        >
          <div className="home__mode-title">{t.multiplayerTitle}</div>
          <div className="home__mode-text">{t.multiplayerDescription}</div>
        </button>

        <button
          type="button"
          className="home__mode-card home__mode-card--tier"
          onClick={onOpenTierList}
        >
          <div className="home__mode-title">{t.tierListTitle}</div>
          <div className="home__mode-text">{t.tierListDescription}</div>
        </button>
      </div>
    </section>
  );
}
