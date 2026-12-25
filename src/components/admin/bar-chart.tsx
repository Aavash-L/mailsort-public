/**
 * One measure over time, as bars. Deliberately not a component library:
 * a server-rendered SVG needs no JavaScript, and the admin page is the only
 * caller.
 *
 * Single series only. The theme has one accent and four greys — a real
 * categorical palette it is not — so two measures mean two charts rather
 * than two colours on one axis.
 */

export interface BarDatum {
  /** The full label, shown on hover and in the table. */
  label: string;
  /** The short label under the axis, on the few ticks that get one. */
  tick?: string;
  value: number;
}

export function BarChart({
  data,
  caption,
  format = (n: number) => String(n),
  empty = "Nothing yet.",
  height = 120,
}: {
  data: BarDatum[];
  caption: string;
  format?: (value: number) => string;
  empty?: string;
  height?: number;
}) {
  const max = Math.max(...data.map((d) => d.value), 0);
  const total = data.reduce((sum, d) => sum + d.value, 0);

  if (data.length === 0 || total === 0) {
    return (
      <div className="space-y-2">
        <p className="text-muted-foreground text-sm">{empty}</p>
        <p className="text-muted-foreground text-xs">{caption}</p>
      </div>
    );
  }

  // Geometry in a 100-wide viewBox so it scales to any container width.
  const slot = 100 / data.length;
  const gap = Math.min(slot * 0.3, 1.2);
  const barWidth = Math.max(slot - gap, 0.4);
  const lastIndex = data.length - 1;
  const peakIndex = data.findIndex((d) => d.value === max);
  const labelled = new Set([peakIndex, lastIndex]);

  return (
    <figure className="space-y-2">
      <svg
        viewBox={`0 0 100 ${height}`}
        preserveAspectRatio="none"
        className="h-[var(--chart-h)] w-full"
        style={{ "--chart-h": `${height}px` } as React.CSSProperties}
        role="img"
        aria-label={caption}
      >
        {/* Baseline only: a grid would compete with 30 thin bars. */}
        <line x1="0" y1={height - 0.5} x2="100" y2={height - 0.5} className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {data.map((datum, index) => {
          const barHeight = max === 0 ? 0 : (datum.value / max) * (height - 16);
          const x = index * slot + gap / 2;
          const y = height - barHeight;
          return (
            <g key={datum.label}>
              {/* A zero day still gets a tick, so a gap reads as "none" rather than "missing". */}
              <rect
                x={x}
                y={datum.value === 0 ? height - 1 : y}
                width={barWidth}
                height={datum.value === 0 ? 1 : barHeight}
                rx={Math.min(barWidth / 2, 1)}
                className={datum.value === 0 ? "fill-border" : "fill-chart-1"}
              >
                <title>{`${datum.label}: ${format(datum.value)}`}</title>
              </rect>
            </g>
          );
        })}
      </svg>

      {/* Labels in HTML, not SVG: the viewBox is stretched, which would skew text. */}
      <div className="text-muted-foreground relative h-4 text-[11px] tabular-nums">
        {data.map((datum, index) =>
          labelled.has(index) || datum.tick ? (
            <span
              key={datum.label}
              className={`absolute -translate-x-1/2 whitespace-nowrap ${
                labelled.has(index) ? "text-foreground font-medium" : ""
              }`}
              style={{
                left: `${Math.min(Math.max((index + 0.5) * slot, 6), 94)}%`,
              }}
            >
              {labelled.has(index) ? format(datum.value) : datum.tick}
            </span>
          ) : null,
        )}
      </div>

      <figcaption className="text-muted-foreground flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <span>{caption}</span>
        <span className="tabular-nums">
          {format(total)} total · peak {format(max)}
        </span>
      </figcaption>

      <details className="text-muted-foreground text-xs">
        <summary className="cursor-pointer">Numbers</summary>
        <table className="mt-2 w-full">
          <tbody>
            {data
              .filter((d) => d.value > 0)
              .map((datum) => (
                <tr key={datum.label} className="border-border border-b last:border-0">
                  <th scope="row" className="py-1 text-left font-normal">
                    {datum.label}
                  </th>
                  <td className="py-1 text-right tabular-nums">{format(datum.value)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** A funnel: one bar per step, each as a share of the first. */
export function FunnelBars({
  steps,
  format = (n: number) => String(n),
}: {
  steps: Array<{ label: string; value: number; note: string }>;
  format?: (value: number) => string;
}) {
  const top = steps[0]?.value ?? 0;
  return (
    <ol className="space-y-3">
      {steps.map((step, index) => {
        const share = top === 0 ? 0 : (step.value / top) * 100;
        const previous = steps[index - 1]?.value;
        return (
          <li key={step.label} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium">{step.label}</span>
              <span className="tabular-nums">
                {format(step.value)}
                {previous !== undefined && previous > 0 ? (
                  <span className="text-muted-foreground">
                    {" "}
                    · {Math.round((step.value / previous) * 100)}% of previous
                  </span>
                ) : null}
              </span>
            </div>
            <div className="bg-muted h-2 w-full overflow-hidden rounded-full">
              <div
                className="bg-chart-1 h-full rounded-full"
                style={{ width: `${Math.max(share, step.value > 0 ? 2 : 0)}%` }}
              />
            </div>
            <p className="text-muted-foreground text-xs">{step.note}</p>
          </li>
        );
      })}
    </ol>
  );
}
