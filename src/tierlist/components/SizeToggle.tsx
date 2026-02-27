type SizeToggleProps = {
  value: "comfortable" | "compact";
  onChange: (value: "comfortable" | "compact") => void;
  labels: { comfortable: string; compact: string };
};

export function SizeToggle({ value, onChange, labels }: SizeToggleProps) {
  const nextValue = value === "comfortable" ? "compact" : "comfortable";
  const label = value === "comfortable" ? labels.comfortable : labels.compact;

  return (
    <button
      type="button"
      onClick={() => onChange(nextValue)}
      className="btn tierlist-btn"
      title={label}
    >
      {label}
    </button>
  );
}
