/** Trading cost multiplier from the VIX: min(cap, max(1, VIX / base)). */
export function stressMultiplier(vix: number, base = 20, cap = 4): number {
  return Math.min(cap, Math.max(1, vix / base));
}

export interface TradingCostInput {
  /** Notional traded, in dollars (absolute). */
  notional: number;
  /** Instrument half-spread in bp. */
  halfSpreadBp: number;
  /** Stress multiplier m for the window. */
  stress: number;
  /** Liquidity per round, in dollars. */
  liquidityUsd?: number;
  /** Impact coefficient eta, in bp. */
  etaBp?: number;
  /** Extra multiple for forced sales (3 in v1). */
  forcedMultiple?: number;
}

/**
 * Square-root impact trading cost in dollars (spec: Engine spec, Trading cost):
 *
 *   cost = Q (h m + eta sqrt(Q m / V)) x 1e-4
 */
export function tradingCostUsd(input: TradingCostInput): number {
  const Q = Math.abs(input.notional);
  if (Q === 0) return 0;
  const V = input.liquidityUsd ?? 2e9;
  const eta = input.etaBp ?? 10;
  const m = input.stress;
  const bp = input.halfSpreadBp * m + eta * Math.sqrt((Q * m) / V);
  return Q * bp * 1e-4 * (input.forcedMultiple ?? 1);
}

/** Notional traded when a weight moves from `from` to `to` on capital K. */
export function tradedNotional(from: number, to: number, capital: number): number {
  return Math.abs(to - from) * capital;
}
