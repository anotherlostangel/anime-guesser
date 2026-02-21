type RoutePlaceholderProps = {
  badge: string;
  title: string;
  description: string;
  onBack: () => void;
  actionLabel?: string;
  onAction?: () => void;
};

export default function RoutePlaceholder({
  badge,
  title,
  description,
  onBack,
  actionLabel,
  onAction,
}: RoutePlaceholderProps) {
  return (
    <section className="panel placeholder">
      <div className="menu__badge">{badge}</div>
      <h1 className="title">{title}</h1>
      <p className="subtitle">{description}</p>

      <div className="placeholder__tag">Coming soon</div>

      <div className="placeholder__actions">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          На главную
        </button>
        {actionLabel && onAction && (
          <button type="button" className="btn btn--primary" onClick={onAction}>
            {actionLabel}
          </button>
        )}
      </div>
    </section>
  );
}

