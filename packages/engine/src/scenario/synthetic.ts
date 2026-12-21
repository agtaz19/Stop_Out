import { createRng } from "../core/rng.ts";
import { BP } from "../core/units.ts";
import type { MarketDay, MarketWindow } from "../market/window.ts";
import { type Curve, type TenorKey, TENORS } from "../pricing/curve.ts";

const TENOR_KEYS = Object.keys(TENORS) as TenorKey[];

/** A yield shift in bp: one number moves every tenor; a record moves tenors separately (missing tenors move 0). */
export type ShiftBp = number | Partial<Record<TenorKey, number>>;

/**
 * A fictional market window, written by the facilitator (spec: Session plans).
 * The path runs from the start curve through optional waypoints to the end
 * shift, with seeded noise pinned at both ends, so the start and end values
 * are exactly what the facilitator entered.
 */
export interface SyntheticSpec {
  seed: string;
  /** Trading days after the start day: 20 to 190 (about one to nine months). */
  tradingDays: number;
  /** Starting yields, in percent (4.25 means 4.25%). */
  startCurvePct: Record<TenorKey, number>;
  /** Change from the start curve at the window end, in bp. */
  endShiftBp: ShiftBp;
  /** Intermediate points, `at` in (0, 1) as a share of the window; shifts are from the start curve. */
  waypoints?: Array<{ at: number; shiftBp: ShiftBp }>;
  /** Day-to-day noise around the path, in bp (0 to 25). */
  dailyNoiseBp: number;
  vix: { start: number; peak: number; end: number; peakAt: number };
  /** Equity path as an index return in percent, or null for a window with no equity market. */
  equity: { endReturnPct: number; waypoints?: Array<{ at: number; returnPct: number }>; dailyVolPct: number } | null;
}

/** Fictional windows are dated from a base far from any real episode, so their dates cannot hint at history. */
const BASE_DATE = Date.UTC(2101, 0, 3);

function tradingDates(count: number): string[] {
  const out: string[] = [];
  for (let t = BASE_DATE; out.length < count; t += 86400000) {
    const wd = new Date(t).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const shiftFor = (s: ShiftBp, k: TenorKey): number => (typeof s === "number" ? s : (s[k] ?? 0));

/** Piecewise-linear interpolation through (0, a0), the waypoints, and (1, a1). */
function interpolate(points: ReadonlyArray<readonly [number, number]>, t: number): number {
  for (let i = 1; i < points.length; i += 1) {
    const [t1, v1] = points[i]!;
    const [t0, v0] = points[i - 1]!;
    if (t <= t1) return t1 === t0 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return points[points.length - 1]![1];
}

/** A Brownian bridge with unit daily steps, zero at both ends. */
function bridge(n: number, draw: () => number): number[] {
  const w = [0];
  for (let i = 1; i <= n; i += 1) w.push(w[i - 1]! + draw());
  const end = w[n]!;
  return w.map((x, i) => x - (i / n) * end);
}

/** Errors that make a spec unusable. Realism concerns are warnings, from `realismWarnings`. */
export function validateSyntheticSpec(spec: SyntheticSpec): string[] {
  const e: string[] = [];
  if (!Number.isInteger(spec.tradingDays) || spec.tradingDays < 20 || spec.tradingDays > 190) e.push("trading days must be a whole number from 20 to 190");
  for (const k of TENOR_KEYS) if (!Number.isFinite(spec.startCurvePct[k])) e.push(`start ${k} yield is missing`);
  if (!(spec.dailyNoiseBp >= 0 && spec.dailyNoiseBp <= 25)) e.push("daily noise must be 0 to 25bp");
  const ats = (spec.waypoints ?? []).map((w) => w.at);
  if (ats.some((a, i) => !(a > 0 && a < 1) || (i > 0 && a <= ats[i - 1]!))) e.push("yield waypoints must be in (0, 1) and increasing");
  const v = spec.vix;
  if (![v.start, v.peak, v.end].every((x) => x >= 5 && x <= 150)) e.push("VIX values must be 5 to 150");
  if (v.peak < Math.max(v.start, v.end)) e.push("the VIX peak must be at least the start and end values");
  if (!(v.peakAt >= 0 && v.peakAt <= 1)) e.push("the VIX peak time must be in [0, 1]");
  if (spec.equity) {
    const eq = spec.equity;
    if (!(eq.endReturnPct > -90)) e.push("the equity return must be above -90%");
    if (!(eq.dailyVolPct >= 0 && eq.dailyVolPct <= 10)) e.push("equity daily volatility must be 0 to 10%");
    const eats = (eq.waypoints ?? []).map((w) => w.at);
    if (eats.some((a, i) => !(a > 0 && a < 1) || (i > 0 && a <= eats[i - 1]!))) e.push("equity waypoints must be in (0, 1) and increasing");
    if ((eq.waypoints ?? []).some((w) => !(w.returnPct > -90))) e.push("equity waypoint returns must be above -90%");
  }
  return e;
}

/**
 * Generate a fictional market window. Deterministic in the spec, so a replay
 * regenerates it exactly. Yields share 80% of their noise across tenors.
 */
export function syntheticWindow(id: string, spec: SyntheticSpec): MarketWindow {
  const errors = validateSyntheticSpec(spec);
  if (errors.length > 0) throw new Error(`${id}: ${errors.join("; ")}`);
  const n = spec.tradingDays;
  const rng = createRng(`synthetic:${spec.seed}`);
  const dates = tradingDates(n + 1);
  const ts = dates.map((_, i) => i / n);

  const common = bridge(n, () => rng.normal());
  const curves: Array<Record<TenorKey, number>> = dates.map(() => ({ "3m": 0, "2y": 0, "5y": 0, "10y": 0, "30y": 0 }));
  for (const k of TENOR_KEYS) {
    const own = bridge(n, () => rng.normal());
    const anchors: Array<[number, number]> = [[0, 0], ...(spec.waypoints ?? []).map((w): [number, number] => [w.at, shiftFor(w.shiftBp, k)]), [1, shiftFor(spec.endShiftBp, k)]];
    for (const [i, t] of ts.entries()) {
      const noise = spec.dailyNoiseBp * (0.8 * common[i]! + 0.6 * own[i]!);
      curves[i]![k] = spec.startCurvePct[k] / 100 + (interpolate(anchors, t) + noise) * BP;
    }
  }

  const v = spec.vix;
  const vixAnchors: Array<[number, number]> =
    v.peakAt <= 0 ? [[0, v.peak], [1, v.end]] : v.peakAt >= 1 ? [[0, v.start], [1, v.peak]] : [[0, v.start], [v.peakAt, v.peak], [1, v.end]];
  const vixNoise = bridge(n, () => rng.normal());

  let equity: number[] | null = null;
  if (spec.equity) {
    const eq = spec.equity;
    const logAnchors: Array<[number, number]> = [
      [0, 0],
      ...(eq.waypoints ?? []).map((w): [number, number] => [w.at, Math.log(1 + w.returnPct / 100)]),
      [1, Math.log(1 + eq.endReturnPct / 100)],
    ];
    const eqNoise = bridge(n, () => rng.normal());
    equity = ts.map((t, i) => 100 * Math.exp(interpolate(logAnchors, t) + (eq.dailyVolPct / 100) * eqNoise[i]!));
  }

  const days: MarketDay[] = dates.map((date, i) => ({
    date,
    curve: curves[i]! as Curve,
    // VIX noise is 3% of its level and pinned at the ends; it never goes below 9.
    vix: Math.max(9, interpolate(vixAnchors, ts[i]!) * (1 + 0.03 * vixNoise[i]!)),
    equity: equity ? equity[i]! : null,
  }));
  const dtYears = (Date.parse(`${dates[n]}T00:00:00Z`) - Date.parse(`${dates[0]}T00:00:00Z`)) / (365 * 86400000);
  return { id, dtYears, days, equityDividends: 0 };
}

/** One row of an uploaded market path (the server parses the CSV into these). */
export interface MarketRow {
  date: string;
  /** Yields in percent. */
  curvePct: Record<TenorKey, number>;
  vix: number;
  /** Equity index level, any base (it is indexed to 100 at the first row), or null. */
  equity: number | null;
}

/** Build a window from an uploaded table of daily rows. */
export function windowFromTable(id: string, rows: readonly MarketRow[]): MarketWindow {
  if (rows.length < 2) throw new Error(`${id}: a market path needs at least two rows`);
  for (let i = 1; i < rows.length; i += 1) {
    if (!(rows[i]!.date > rows[i - 1]!.date)) throw new Error(`${id}: dates must be strictly increasing (row ${i + 1})`);
  }
  const hasEquity = rows.every((r) => r.equity !== null && r.equity > 0);
  const base = hasEquity ? rows[0]!.equity! : null;
  const days: MarketDay[] = rows.map((r) => {
    const curve = {} as Record<TenorKey, number>;
    for (const k of TENOR_KEYS) {
      const pct = r.curvePct[k];
      if (!Number.isFinite(pct)) throw new Error(`${id}: ${r.date} has no ${k} yield`);
      curve[k] = pct / 100;
    }
    return { date: r.date, curve, vix: r.vix, equity: base === null ? null : (100 * r.equity!) / base };
  });
  const span = Date.parse(`${rows[rows.length - 1]!.date}T00:00:00Z`) - Date.parse(`${rows[0]!.date}T00:00:00Z`);
  return { id, dtYears: span / (365 * 86400000), days, equityDividends: 0 };
}

/**
 * Plain-language warnings for a window that is valid but unlike any real
 * market. The facilitator sees them before the session and may proceed.
 */
export function realismWarnings(w: MarketWindow): string[] {
  const out = new Set<string>();
  for (const [i, d] of w.days.entries()) {
    for (const k of TENOR_KEYS) {
      if (d.curve[k] < -0.01 || d.curve[k] > 0.2) out.add(`${k} yield outside -1% to 20% (${d.date})`);
    }
    if (Math.abs(d.curve["10y"] - d.curve["2y"]) > 0.04) out.add(`2s10s wider than 400bp (${d.date})`);
    if (d.vix > 90) out.add(`VIX above 90 (${d.date})`);
    const prev = w.days[i - 1];
    if (!prev) continue;
    if (Math.abs(d.curve["10y"] - prev.curve["10y"]) > 0.004) out.add(`10y moved more than 40bp in one day (${d.date})`);
    if (d.equity !== null && prev.equity !== null && Math.abs(d.equity / prev.equity - 1) > 0.12) out.add(`equity moved more than 12% in one day (${d.date})`);
  }
  if (w.dtYears < 26 / 365 || w.dtYears > 0.75 + 1e-9) out.add("window shorter than four weeks or longer than nine months");
  return [...out];
}
