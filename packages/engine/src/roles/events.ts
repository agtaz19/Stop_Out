/**
 * Pension liability return on the 30y yield (duration 16, convexity 350):
 *
 *   r_L = y30 dt - D dy + C dy^2 / 2
 */
export function pensionLiabilityReturn(y30Start: number, dy30: number, dtYears: number, duration = 16, convexity = 350): number {
  return y30Start * dtYears - duration * dy30 + 0.5 * convexity * dy30 * dy30;
}

/**
 * Bank deposit-run probability each round, rising with unrealized HTM losses U
 * on capital K (spec: Engine spec, Bank treasury: deposit run):
 *
 *   p = min(0.50, 0.05 + 2 max(0, -U / K))
 */
export function bankRunProbability(unrealizedHtmPnl: number, capital: number, certain = false): number {
  if (certain) return 1;
  if (!(capital > 0)) throw new RangeError("capital must be positive");
  return Math.min(0.5, 0.05 + 2 * Math.max(0, -unrealizedHtmPnl / capital));
}

/** Share of capital withdrawn in a deposit run. */
export const DEPOSIT_RUN_SHARE = 0.2;
