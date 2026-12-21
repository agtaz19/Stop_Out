import { BP } from "../core/units.ts";
import { modifiedDuration, parBondRoundReturn } from "./bond.ts";
import { TENORS, type Curve, yieldAt } from "./curve.ts";

/** Cash earns the 3m bill rate at the start of the window. */
export function cashReturn(bill3m0: number, dtYears: number): number {
  return bill3m0 * dtYears;
}

/** S&P futures: index total return minus financing at the bill rate. */
export function equityFuturesReturn(s0: number, s1: number, dividends: number, bill3m0: number, dtYears: number): number {
  return (s1 + dividends) / s0 - 1 - bill3m0 * dtYears;
}

export type BondTenor = "2y" | "10y" | "30y";

/** One round's return on a par bond of the given tenor, priced on the start and end curves. */
export function bondRoundReturn(tenor: BondTenor, start: Curve, end: Curve, dtYears: number): number {
  const n = TENORS[tenor];
  return parBondRoundReturn(n, dtYears, start[tenor], yieldAt(end, n - dtYears));
}

/** Steepener DV01 per leg: 10% weight is $5k per leg per $100M of capital. */
export function steepenerLegDv01(weight: number, capital: number): number {
  return 5e-4 * weight * capital;
}

/**
 * Steepener P&L in dollars (long 2y, short 10y, DV01-matched, both legs
 * financed in repo at rate rho). Gains when the 10y rises relative to the
 * 2y, and earns carry when the curve is inverted.
 */
export function steepenerPnl(weight: number, capital: number, start: Curve, end: Curve, dtYears: number, repoRate: number): number {
  const dv01 = steepenerLegDv01(weight, capital);
  const d2 = modifiedDuration(start["2y"], TENORS["2y"], start["2y"]);
  const d10 = modifiedDuration(start["10y"], TENORS["10y"], start["10y"]);
  const curveMove = end["10y"] - start["10y"] - (end["2y"] - start["2y"]);
  const carry = dtYears * ((start["2y"] - repoRate) / d2 - (start["10y"] - repoRate) / d10);
  return (dv01 / BP) * (curveMove + carry);
}

export interface SleeveWeights {
  w2: number;
  w10: number;
  w30: number;
  equityFutures: number;
  steepener: number;
}

export interface EquityPath {
  s0: number;
  s1: number;
  dividends: number;
}

export interface SleeveRoundInput {
  weights: SleeveWeights;
  capital: number;
  start: Curve;
  end: Curve;
  dtYears: number;
  equity: EquityPath | null;
  repoSpreadBp: number;
  tradingCostUsd: number;
}

export interface SleeveRoundResult {
  total: number;
  cashWeight: number;
  components: {
    bonds: Record<BondTenor, number>;
    equityFutures: number;
    cash: number;
    repo: number;
    steepener: number;
    tradingCost: number;
  };
}

/**
 * One sleeve's return for a round (spec: Engine spec, Fund return):
 *
 *   R = sum w_n r_n + w_ES r_ES + max(c,0) r_cash + min(c,0)(y3m + s) dt + (P&L_st - costs) / K
 *
 * Cash c is whatever the funded bond weights leave; futures and the
 * steepener are unfunded. Components are contributions to R.
 */
export function sleeveRoundReturn(input: SleeveRoundInput): SleeveRoundResult {
  const { weights: w, capital: K, start, end, dtYears: dt } = input;
  if (!(K > 0)) throw new RangeError("capital must be positive");
  const bill = start["3m"];
  const repoRate = bill + input.repoSpreadBp * BP;
  const c = 1 - w.w2 - w.w10 - w.w30;

  const bonds: Record<BondTenor, number> = {
    "2y": w.w2 * bondRoundReturn("2y", start, end, dt),
    "10y": w.w10 * bondRoundReturn("10y", start, end, dt),
    "30y": w.w30 * bondRoundReturn("30y", start, end, dt),
  };
  let equityFutures = 0;
  if (w.equityFutures !== 0) {
    if (!input.equity) throw new Error("equity futures held but no equity data for the window");
    const e = input.equity;
    equityFutures = w.equityFutures * equityFuturesReturn(e.s0, e.s1, e.dividends, bill, dt);
  }
  const cash = Math.max(c, 0) * cashReturn(bill, dt);
  const repo = Math.min(c, 0) * repoRate * dt;
  const steepener = w.steepener === 0 ? 0 : steepenerPnl(w.steepener, K, start, end, dt, repoRate) / K;
  const tradingCost = -input.tradingCostUsd / K;

  const total = bonds["2y"] + bonds["10y"] + bonds["30y"] + equityFutures + cash + repo + steepener + tradingCost;
  return { total, cashWeight: c, components: { bonds, equityFutures, cash, repo, steepener, tradingCost } };
}
