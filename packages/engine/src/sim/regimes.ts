import type { Rng } from "../core/rng.ts";
import type { TenorKey } from "../pricing/curve.ts";
import type { SyntheticSpec } from "../scenario/synthetic.ts";

/**
 * Market regimes for calibration (spec: Calibration). Each draws a fictional
 * window whose shape resembles a family of real episodes without copying
 * any one of them, so calibration does not wait for real data.
 */
export type Regime = "calm" | "selloff" | "rally" | "stress" | "inflation-scare" | "whipsaw";

export const REGIMES: readonly Regime[] = ["calm", "selloff", "rally", "stress", "inflation-scare", "whipsaw"];

/**
 * How often each regime is drawn when none is chosen. Weighted toward the
 * eventful regimes the curated episodes favor, with calm windows common
 * enough that a passive fund is not penalized every session.
 */
export const REGIME_WEIGHTS: Readonly<Record<Regime, number>> = {
  calm: 0.25,
  selloff: 0.15,
  rally: 0.15,
  stress: 0.1,
  "inflation-scare": 0.15,
  whipsaw: 0.2,
};

type Shift = Record<TenorKey, number>;

/** Keep every yield at or above 0.05% at the end and at waypoints. */
function floorShift(start: Record<TenorKey, number>, shift: Shift): Shift {
  const out = { ...shift };
  for (const k of Object.keys(out) as TenorKey[]) out[k] = Math.max(out[k], (0.05 - start[k]) * 100);
  return out;
}

/** A random fictional window of the given regime. */
export function regimeSpec(regime: Regime, rng: Rng, seed: string): SyntheticSpec {
  const u = (a: number, b: number) => rng.uniform(a, b);
  const level = u(1.5, 6);
  const slopeBp = u(-80, 200);
  const start = {
    "3m": Math.max(0.1, level + u(-0.3, 0.6) - Math.max(0, slopeBp) / 400),
    "2y": level,
    "5y": level + (0.4 * slopeBp) / 100,
    "10y": level + slopeBp / 100,
    "30y": level + slopeBp / 100 + u(0, 0.4),
  };
  const parallel = (bp: number): Shift => ({ "3m": bp, "2y": bp, "5y": bp, "10y": bp, "30y": bp });

  let end: Shift;
  let waypoints: SyntheticSpec["waypoints"] = [];
  let vix: SyntheticSpec["vix"];
  let equity: NonNullable<SyntheticSpec["equity"]>;
  let noise = u(3, 7);

  switch (regime) {
    case "calm": {
      const p = 15 * rng.normal();
      const twist = 10 * rng.normal();
      end = { "3m": p / 2, "2y": p - twist / 2, "5y": p, "10y": p + twist / 2, "30y": p + twist };
      const v0 = u(12, 18);
      vix = { start: v0, peak: v0 + u(2, 6), end: v0 + u(-2, 2), peakAt: u(0.2, 0.8) };
      equity = { endReturnPct: u(1, 6), dailyVolPct: 0.8 };
      noise = u(2, 4);
      break;
    }
    case "selloff": {
      const ten = u(30, 90);
      end = { "3m": u(0, 25), "2y": u(10, 40), "5y": ten * 0.8, "10y": ten, "30y": ten * u(0.9, 1.1) };
      const v0 = u(15, 22);
      vix = { start: v0, peak: v0 + u(5, 12), end: v0 + u(0, 5), peakAt: u(0.3, 0.8) };
      equity = { endReturnPct: u(-6, 4), dailyVolPct: 1.1 };
      break;
    }
    case "rally": {
      const two = u(40, 120);
      end = { "3m": -u(0, 100), "2y": -two, "5y": -two * 0.8, "10y": -u(20, 70), "30y": -u(10, 50) };
      const v0 = u(18, 28);
      vix = { start: v0, peak: v0 + u(5, 20), end: v0 + u(-5, 5), peakAt: u(0.2, 0.6) };
      equity = { endReturnPct: u(-4, 10), dailyVolPct: 1.3 };
      break;
    }
    case "stress": {
      const ten = u(30, 100);
      const two = u(50, 150);
      end = { "3m": -u(20, 150), "2y": -two, "5y": -two * 0.8, "10y": -ten, "30y": -ten * 0.8 };
      const at = u(0.2, 0.4);
      // Funding stress: a brief selloff in the long end before the rally.
      waypoints = [{ at, shiftBp: { "3m": end["3m"] / 2, "2y": -two / 2, "5y": 0, "10y": u(10, 40), "30y": u(15, 50) } }];
      vix = { start: u(18, 25), peak: u(45, 80), end: u(25, 40), peakAt: at };
      equity = { endReturnPct: -u(5, 20), waypoints: [{ at, returnPct: -u(15, 30) }], dailyVolPct: 2.5 };
      noise = u(6, 10);
      break;
    }
    case "inflation-scare": {
      end = { "3m": u(25, 75), "2y": u(40, 120), "5y": u(30, 90), "10y": u(20, 60), "30y": u(10, 40) };
      const v0 = u(18, 25);
      vix = { start: v0, peak: v0 + u(5, 15), end: v0 + u(0, 8), peakAt: u(0.4, 0.9) };
      equity = { endReturnPct: u(-10, 2), dailyVolPct: 1.4 };
      break;
    }
    case "whipsaw": {
      const swing = (rng.next() < 0.5 ? -1 : 1) * u(40, 80);
      const back = 15 * rng.normal();
      waypoints = [{ at: u(0.35, 0.65), shiftBp: parallel(swing) }];
      end = parallel(back);
      const v0 = u(15, 25);
      vix = { start: v0, peak: v0 + u(8, 20), end: v0 + u(-3, 5), peakAt: waypoints[0]!.at };
      equity = { endReturnPct: u(-6, 6), waypoints: [{ at: waypoints[0]!.at, returnPct: -Math.sign(swing) * u(2, 8) }], dailyVolPct: 1.2 };
      break;
    }
  }

  vix.peak = Math.max(vix.peak, vix.start, vix.end);
  return {
    seed,
    tradingDays: Math.round(u(40, 90)),
    startCurvePct: start,
    endShiftBp: floorShift(start, end),
    waypoints: waypoints.map((w) => ({ at: w.at, shiftBp: typeof w.shiftBp === "number" ? floorShift(start, parallel(w.shiftBp)) : floorShift(start, { ...parallel(0), ...w.shiftBp }) })),
    dailyNoiseBp: noise,
    vix,
    equity,
  };
}
