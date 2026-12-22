/**
 * Initial margin in cash at lock: 8% of S&P futures notional plus 2% of each
 * steepener leg's notional (spec: Engine spec, Margin calls and stop-outs).
 */
export function initialMarginUsd(equityFuturesNotional: number, steepenerLegNotionals: readonly number[], esRate = 0.08, legRate = 0.02): number {
  return esRate * Math.abs(equityFuturesNotional) + legRate * steepenerLegNotionals.reduce((a, n) => a + Math.abs(n), 0);
}

/** Notional of one steepener leg from its DV01 and modified duration. */
export function legNotionalFromDv01(dv01: number, modifiedDuration: number): number {
  return dv01 / (modifiedDuration * 1e-4);
}

/**
 * Repo haircuts by tenor at a VIX of 20 or below (spec: Engine spec, Margin
 * calls and stop-outs). Bond positions, long or short, are financed in repo
 * and the fund keeps the cash; the haircut is the margin it posts. Haircuts
 * scale with the same VIX multiplier as trading costs, so they rise in stress.
 */
export const REPO_HAIRCUT: Readonly<Record<"w2" | "w10" | "w30", number>> = { w2: 0.01, w10: 0.02, w30: 0.04 };

/** Haircut rate on one tenor at a given stress multiplier (see `stressMultiplier`). */
export function haircutRate(base: number, stress: number): number {
  return base * stress;
}

/**
 * Variation margin at a point of the path: any loss on futures and the
 * steepener, any loss on the bond book (long or short, all of it financed),
 * and any rise in haircuts since the round opened.
 */
export function variationMarginUsd(futuresPnl: number, bondPnl: number, haircutIncreaseUsd = 0): number {
  return Math.max(0, -futuresPnl) + Math.max(0, -bondPnl) + Math.max(0, haircutIncreaseUsd);
}

/**
 * Liquidity buffer: capital less the haircuts posted on the bond book and
 * the initial margin posted on futures and the steepener.
 */
export function bufferUsd(capital: number, haircutsUsd: number, initialMargin: number): number {
  return Math.max(0, capital - haircutsUsd - initialMargin);
}

/** Margin shortfall penalty in points: 20 x min(3, max(1, peak VIX / 20)). */
export function marginShortfallPenalty(peakVix: number): number {
  return 20 * Math.min(3, Math.max(1, peakVix / 20));
}

export interface MarginAssessment {
  met: boolean;
  shortfall: number;
  penaltyPoints: number;
}

export function assessMarginCall(variationMargin: number, buffer: number, peakVix: number): MarginAssessment {
  const shortfall = Math.max(0, variationMargin - buffer);
  return shortfall > 0
    ? { met: false, shortfall, penaltyPoints: marginShortfallPenalty(peakVix) }
    : { met: true, shortfall: 0, penaltyPoints: 0 };
}
