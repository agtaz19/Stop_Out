import { BP } from "../core/units.ts";
import type { Curve, TenorKey } from "../pricing/curve.ts";

/** One trading day of the (blinded) market the engine prices on. */
export interface MarketDay {
  date: string;
  curve: Curve;
  /** S&P 500 indexed to 100 at the window start, or null when unavailable. */
  equity: number | null;
  vix: number;
}

export interface MarketWindow {
  id: string;
  dtYears: number;
  days: readonly MarketDay[];
  /** Index dividends over the window, in index points (0 until a total-return source is chosen). */
  equityDividends: number;
}

export const windowStart = (w: MarketWindow): MarketDay => w.days[0]!;
export const windowEnd = (w: MarketWindow): MarketDay => w.days[w.days.length - 1]!;
export const peakVix = (w: MarketWindow): number => Math.max(...w.days.map((d) => d.vix));

/** Years from the window start to `date`, on the same calendar-day basis as dt. */
export function yearsSinceStart(w: MarketWindow, date: string): number {
  const ms = Date.parse(`${date}T00:00:00Z`) - Date.parse(`${windowStart(w).date}T00:00:00Z`);
  return ms / (365 * 86400000);
}

/** The subset of a data/episodes/<id>.json file the engine reads. */
export interface EpisodeFile {
  id: string;
  window: { start: string; end: string; dt_years: number };
  series: Record<string, { daily: Array<[string, number]> }>;
  /** Pre-window statistics written by the data pipeline (data/build_episodes.py). */
  derived?: { analyst_panel?: { dgs10?: { vs_1y_avg_bp?: number | null } } };
}

const SERIES_FOR_TENOR: Record<TenorKey, string> = {
  "3m": "DGS3MO",
  "2y": "DGS2",
  "5y": "DGS5",
  "10y": "DGS10",
  "30y": "DGS30",
};

function forwardFill(daily: Array<[string, number]>, dates: readonly string[]): Array<number | null> {
  const out: Array<number | null> = [];
  let j = 0;
  let last: number | null = null;
  for (const d of dates) {
    while (j < daily.length && daily[j]![0] <= d) last = daily[j++]![1];
    out.push(last);
  }
  return out;
}

/**
 * Build the blinded market window from a built episode file
 * (spec: Engine spec, Episode blinding). Every Treasury yield is shifted by
 * `offsetBp`, the S&P is indexed to 100 at its first value in the window,
 * and series gaps are forward-filled. Trading days follow the 10y series.
 */
export function windowFromEpisode(ep: EpisodeFile, offsetBp: number): MarketWindow {
  const ten = ep.series["DGS10"];
  if (!ten || ten.daily.length < 2) throw new Error(`${ep.id}: 10y series is missing or too short`);
  const dates = ten.daily.map(([d]) => d);

  const tenors = {} as Record<TenorKey, Array<number | null>>;
  for (const [k, sid] of Object.entries(SERIES_FOR_TENOR) as [TenorKey, string][]) {
    const s = ep.series[sid];
    if (!s) throw new Error(`${ep.id}: required series ${sid} is missing`);
    tenors[k] = forwardFill(s.daily, dates);
  }
  const vixSeries = ep.series["VIXCLS"];
  if (!vixSeries) throw new Error(`${ep.id}: VIX series is missing`);
  const vix = forwardFill(vixSeries.daily, dates);
  const spxSeries = ep.series["SP500"];
  const spx = spxSeries ? forwardFill(spxSeries.daily, dates) : dates.map(() => null);
  const spxBase = spx.find((v) => v !== null) ?? null;

  const days: MarketDay[] = dates.map((date, i) => {
    const curve = {} as Record<TenorKey, number>;
    for (const k of Object.keys(SERIES_FOR_TENOR) as TenorKey[]) {
      const pct = tenors[k][i];
      if (pct === null || pct === undefined) throw new Error(`${ep.id}: no ${k} yield on or before ${date}`);
      curve[k] = pct / 100 + offsetBp * BP;
    }
    const v = vix[i];
    if (v === null || v === undefined) throw new Error(`${ep.id}: no VIX on or before ${date}`);
    const e = spx[i];
    const equity = e === null || e === undefined || spxBase === null ? null : (100 * e) / spxBase;
    return { date, curve, vix: v, equity };
  });

  return { id: ep.id, dtYears: ep.window.dt_years, days, equityDividends: 0 };
}
