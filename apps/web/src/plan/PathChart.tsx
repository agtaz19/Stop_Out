import type { MarketWindow } from "@stop-out/engine";

/** The 10y and 2y path of one round's market, with VIX underneath. Hand-built SVG. */
export function PathChart({ w, width = 520, height = 180 }: { w: MarketWindow; width?: number; height?: number }) {
  const days = w.days;
  const top = 10;
  const yH = height * 0.62;
  const vTop = yH + 26;
  const vH = height - vTop - 6;
  const left = 46;
  const right = width - 8;
  const ys = days.flatMap((d) => [d.curve["2y"], d.curve["10y"]]);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys) + 1e-6;
  const vmax = Math.max(40, ...days.map((d) => d.vix));
  const x = (i: number) => left + ((right - left) * i) / Math.max(1, days.length - 1);
  const y = (v: number) => top + (1 - (v - lo) / (hi - lo)) * (yH - top);
  const vy = (v: number) => vTop + (1 - v / vmax) * vH;
  const line = (f: (i: number) => number) => days.map((_, i) => `${x(i).toFixed(1)},${f(i).toFixed(1)}`).join(" ");
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const move = (k: "2y" | "10y") => Math.round((last.curve[k] - first.curve[k]) * 1e4);
  return (
    <svg width="100%" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`2y ${move("2y")}bp and 10y ${move("10y")}bp over ${days.length - 1} trading days; VIX peak ${Math.round(Math.max(...days.map((d) => d.vix)))}`} style={{ maxWidth: width, display: "block" }}>
      <g font-family="IBM Plex Mono, monospace" font-size="11" fill="var(--muted)">
        <text x="0" y={y(hi) + 4}>{(hi * 100).toFixed(2)}</text>
        <text x="0" y={y(lo) + 4}>{(lo * 100).toFixed(2)}</text>
        <text x="0" y={vy(vmax) + 9}>VIX</text>
      </g>
      <line x1={left} x2={right} y1={y(hi)} y2={y(hi)} stroke="var(--line)" />
      <line x1={left} x2={right} y1={y(lo)} y2={y(lo)} stroke="var(--line)" />
      <polyline points={line((i) => y(days[i]!.curve["2y"]))} fill="none" stroke="var(--muted)" stroke-width="1.5" />
      <polyline points={line((i) => y(days[i]!.curve["10y"]))} fill="none" stroke="var(--text)" stroke-width="2" />
      <line x1={left} x2={right} y1={vy(20)} y2={vy(20)} stroke="var(--line)" stroke-dasharray="3 3" />
      <polyline points={line((i) => vy(days[i]!.vix))} fill="none" stroke="var(--warn)" stroke-width="1.5" />
      <g font-family="IBM Plex Mono, monospace" font-size="11">
        <text x={right} y={y(last.curve["10y"]) - 6} text-anchor="end" fill="var(--text)">
          10y {move("10y") > 0 ? "+" : ""}
          {move("10y")}bp
        </text>
        <text x={right} y={y(last.curve["2y"]) + 14} text-anchor="end" fill="var(--muted)">
          2y {move("2y") > 0 ? "+" : ""}
          {move("2y")}bp
        </text>
      </g>
    </svg>
  );
}
