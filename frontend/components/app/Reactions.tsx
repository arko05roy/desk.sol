/**
 * The last reports' price reactions (close before the report → next open), the real data the
 * expected move is computed from. Up bars rise, down bars fall, labelled with the move in words
 * so colour never carries meaning alone. Dashed lines: ± the expected move.
 */
type Reaction = { date: string; from: number; to: number };

export function parseReactions(evidence: unknown): Reaction[] {
  const rx = (evidence as { reactions?: unknown } | null)?.reactions;
  if (!Array.isArray(rx)) return [];
  return rx
    .filter((r): r is Reaction => typeof r?.date === "string" && typeof r?.from === "number" && typeof r?.to === "number" && r.from > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function Reactions({ data, expectedBps, ticker }: { data: Reaction[]; expectedBps: number | null; ticker: string }) {
  const W = 640, H = 230, top = 26, bottom = 34, mid = top + (H - top - bottom) / 2, half = (H - top - bottom) / 2;
  const moves = data.map((r) => ((r.to - r.from) / r.from) * 100);
  const em = expectedBps ? expectedBps / 100 : 0;
  const scale = Math.max(em, ...moves.map(Math.abs), 1) * 1.15;
  const slot = W / data.length;
  const bw = Math.min(44, slot * 0.46);
  const y = (v: number) => mid - (v / scale) * half;
  const fmt = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}%`;
  const label = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });

  return (
    <figure style={{ margin: 0 }}>
      <svg className="rx" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${ticker} moves after its last ${data.length} reports: ${moves.map(fmt).join(", ")}.`}>
        <line className="zero" x1={0} x2={W} y1={mid} y2={mid} />
        {em > 0 && (
          <>
            <line className="band" x1={0} x2={W} y1={y(em)} y2={y(em)} />
            <line className="band" x1={0} x2={W} y1={y(-em)} y2={y(-em)} />
          </>
        )}
        {moves.map((v, i) => {
          const cx = slot * i + slot / 2;
          const y0 = Math.min(y(v), mid), h = Math.max(1.5, Math.abs(y(v) - mid));
          return (
            <g key={data[i]!.date}>
              <rect className={v >= 0 ? "bar-up" : "bar-down"} x={cx - bw / 2} y={y0} width={bw} height={h} rx={2} />
              <text className="val" x={cx} y={v >= 0 ? y0 - 7 : y0 + h + 15} textAnchor="middle">
                {fmt(v)}
              </text>
              <text x={cx} y={H - 8} textAnchor="middle">
                {label(data[i]!.date)}
              </text>
            </g>
          );
        })}
      </svg>
      <figcaption className="rx-legend">
        <span>Close before the report to the next open</span>
        {em > 0 && (
          <span>
            <i aria-hidden="true" />± expected move
          </span>
        )}
      </figcaption>
    </figure>
  );
}
