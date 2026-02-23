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
  return (
    <section className="panel home">
      <div className="menu__badge">Anime Guesser</div>
      <h1 className="title">Choose mode</h1>
      <p className="subtitle">
        Classic frame mode, opening placeholder, tier-list route and a new
        multiplayer lobby.
      </p>

      <div className="home__modes">
        <button
          type="button"
          className="home__mode-card home__mode-card--frame"
          onClick={onOpenFrameMode}
        >
          <div className="home__mode-title">Guess by frame</div>
          <div className="home__mode-text">
            Configure title pool and start solo gameplay.
          </div>
        </button>

        <button
          type="button"
          className="home__mode-card home__mode-card--opening"
          onClick={onOpenOpeningMode}
        >
          <div className="home__mode-title">Guess by opening</div>
          <div className="home__mode-text">
            Route placeholder. Gameplay logic will be added later.
          </div>
        </button>

        <button
          type="button"
          className="home__mode-card home__mode-card--multi"
          onClick={onOpenMultiplayer}
        >
          <div className="home__mode-title">Multiplayer room</div>
          <div className="home__mode-text">
            Private lobby with invite links, owner controls and shared rounds.
          </div>
        </button>
      </div>

      <div className="home__actions">
        <button type="button" className="btn btn--ghost" onClick={onOpenTierList}>
          Tier-list
        </button>
      </div>
    </section>
  );
}
