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
 * Variation margin at the window's worst point: any loss on futures and the
 * steepener, plus the repo-financed share of any loss on bonds.
 */
export function variationMarginUsd(worstFuturesPnl: number, worstBondPnl: number, repoNotional: number, bondNotional: number): number {
  const repoShare = bondNotional > 0 ? Math.min(1, Math.max(0, repoNotional) / bondNotional) : 0;
  return Math.max(0, -worstFuturesPnl) + Math.max(0, -worstBondPnl) * repoShare;
}

/**
 * Liquidity buffer: positive cash above initial margin, plus 2y holdings not
 * financed with repo. A 2y note bought with borrowed money cannot also be the buffer.
 */
export function bufferUsd(cash: number, initialMargin: number, twoYearValue: number, repoShareOfBonds: number): number {
  const freeCash = Math.max(0, cash - initialMargin);
  return freeCash + Math.max(0, twoYearValue) * (1 - Math.min(1, Math.max(0, repoShareOfBonds)));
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
