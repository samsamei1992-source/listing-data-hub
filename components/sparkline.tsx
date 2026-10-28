export function Sparkline({ values }: { values: Array<number | null> | undefined }) {
  const recent = values?.slice(-7);
  const known = recent?.filter((value): value is number => value != null) ?? [];
  if (!recent || known.length === 0) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }
  const width = 72;
  const height = 22;
  const min = Math.min(...known);
  const max = Math.max(...known);
  const span = max - min || 1;
  const coords = recent.flatMap((value, index) => {
    if (value == null) return [];
    const x = (index / Math.max(recent.length - 1, 1)) * (width - 2) + 1;
    const y = height - ((value - min) / span) * (height - 4) - 2;
    return [{ x, y }];
  });
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Seven-day volume">
      {coords.length === 1 ? (
        <circle cx={coords[0]?.x} cy={coords[0]?.y} r="2" className="fill-primary" />
      ) : (
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className="text-primary"
          points={coords.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ")}
        />
      )}
    </svg>
  );
}
