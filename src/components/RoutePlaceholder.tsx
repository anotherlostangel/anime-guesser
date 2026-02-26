import { i18n } from "../lib/i18n";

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
  const t = i18n.placeholder;
  const common = i18n.common;

  return (
    <section className="panel placeholder">
      <div className="menu__badge">{badge}</div>
      <h1 className="title">{title}</h1>
      <p className="subtitle">{description}</p>

      <div className="placeholder__tag">{t.comingSoon}</div>

      <div className="placeholder__actions">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          {common.home}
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
