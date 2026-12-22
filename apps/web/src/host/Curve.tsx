import { bp } from "../lib/format.ts";

type Curve = Record<"3m" | "2y" | "5y" | "10y" | "30y", number>;
const TENORS = ["3m", "2y", "5y", "10y", "30y"] as const;
const XS = [100, 270, 440, 610, 840];

/** Prior and this round's curve with bp changes (Monitor_Resolve mockup). Hand-built SVG, no chart library. */
export function CurveChart({ prior, now }: { prior: Curve; now: Curve }) {
  const ys = TENORS.flatMap((t) => [prior[t], now[t]]);
  const step = 0.004;
  const lo = Math.floor((Math.min(...ys) - 0.0005) / step) * step;
  let hi = Math.ceil((Math.max(...ys) + 0.0005) / step) * step;
  if (hi - lo < 3 * step) hi = lo + 3 * step;
  const lines = Math.round((hi - lo) / step);
  const y = (v: number) => 420 - ((v - lo) / (hi - lo)) * 380;
  const pts = (c: Curve) => TENORS.map((t, i) => `${XS[i]},${y(c[t]).toFixed(1)}`).join(" ");
  const moves = TENORS.map((t) => (now[t] - prior[t]) * 1e4);
  const label = `Yield curve change by tenor: ${TENORS.map((t, i) => `${t} ${bp(moves[i]!)}`).join(", ")}`;
  return (
    <svg width="896" height="440" viewBox="0 0 900 470" role="img" aria-label={label}>
      <g stroke="var(--line)" stroke-width="1">
        {Array.from({ length: lines + 1 }, (_, i) => {
          const v = lo + i * step;
          return <line x1="70" y1={y(v)} x2="880" y2={y(v)} />;
        })}
      </g>
      <g font-family="IBM Plex Mono, monospace" font-size="16" fill="var(--muted)">
        {Array.from({ length: lines + 1 }, (_, i) => {
          const v = lo + i * step;
          return (
            <text x="10" y={y(v) + 5}>
              {(v * 100).toFixed(1)}%
            </text>
          );
        })}
        {TENORS.map((t, i) => (
          <text x={XS[i]} y="458" text-anchor="middle">
            {t}
          </text>
        ))}
      </g>
      <polyline points={pts(prior)} fill="none" stroke="var(--quiet-line)" stroke-width="3" />
      <polyline points={pts(now)} fill="none" stroke="var(--text)" stroke-width="4" />
      <g fill="var(--text)">
        {TENORS.map((t, i) => (
          <circle cx={XS[i]} cy={y(now[t])} r="6" />
        ))}
      </g>
      <g font-family="IBM Plex Mono, monospace" font-size="20" font-weight="600" text-anchor="middle">
        {TENORS.map((t, i) => {
          const m = moves[i]!;
          const above = now[t] >= prior[t];
          return (
            <text x={XS[i]} y={above ? y(now[t]) - 19 : y(now[t]) + 33} fill={m > 0 ? "var(--warn)" : "var(--accent)"}>
              {bp(m, 0, "")}
            </text>
          );
        })}
      </g>
    </svg>
  );
}

/** Name the curve move the way a desk would. */
export function curveMoveLabel(prior: Curve, now: Curve): string {
  const d2 = (now["2y"] - prior["2y"]) * 1e4;
  const d10 = (now["10y"] - prior["10y"]) * 1e4;
  const slope = d10 - d2;
  const head = `2y ${bp(d2)}, 10y ${bp(d10)}`;
  if (Math.abs(slope) < 2) return `${head}: ${Math.abs(d10) < 2 ? "little changed" : d10 > 0 ? "parallel rise" : "parallel fall"}`;
  const kind = slope > 0 ? "steepener" : "flattener";
  const dir = d2 > 0 && d10 > 0 ? "bear " : d2 < 0 && d10 < 0 ? "bull " : "twist ";
  return `${head}: ${dir}${kind}, 2s10s ${bp(slope)}`;
}
