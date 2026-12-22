/**
 * Live checks on the phone, computed with the engine's own functions so the
 * numbers match what the server enforces at submission and charges at the
 * lock. Nothing here decides anything; the server checks every input again.
 */
import {
  BOND_KEYS,
  type BondNotionals,
  bufferCapacityBp,
  checkAllocation,
  collateralLayout,
  type Curve,
  dv01PerDollar,
  haircutsPosted,
  initialMarginUsd,
  liquidCollateral,
  MANDATES,
  REPO_HAIRCUT,
  type Role,
  type SleeveWeights,
  steepenerLegNotionals,
  TENORS,
  tradedNotional,
  tradingCostUsd,
  zeroNotionals,
} from "@stop-out/engine";

export type { SleeveWeights };
export const INSTRUMENTS = ["w2", "w10", "w30", "equityFutures", "steepener"] as const;
export const ZERO: SleeveWeights = { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 };

export interface Costs {
  halfSpreadBp: Record<string, number>;
  liquidityUsd: number;
  etaBp: number;
  repoHaircut: Record<"w2" | "w10" | "w30", number>;
}

const halve = (w: SleeveWeights): SleeveWeights => ({ w2: w.w2 / 2, w10: w.w10 / 2, w30: w.w30 / 2, equityFutures: w.equityFutures / 2, steepener: w.steepener / 2 });

/** Weights the engine applies: half of the target after a drawdown stop. */
export const appliedWeights = (target: SleeveWeights, halfCapital: boolean): SleeveWeights => (halfCapital ? halve(target) : target);

/** Estimated cost of moving from the held weights to the target, at this round's spreads and stress. */
export function estimatedTradingCost(held: SleeveWeights, target: SleeveWeights, capital: number, stress: number, costs: Costs): number {
  return INSTRUMENTS.reduce(
    (sum, i) =>
      sum +
      tradingCostUsd({
        notional: tradedNotional(held[i], target[i], capital),
        halfSpreadBp: costs.halfSpreadBp[i] ?? 0,
        stress,
        liquidityUsd: costs.liquidityUsd,
        etaBp: costs.etaBp,
      }),
    0,
  );
}

export const dv01Usd = (curve: Curve, key: "w2" | "w10" | "w30", notional: number): number => {
  const tenor = key === "w2" ? "2y" : key === "w10" ? "10y" : "30y";
  return notional * dv01PerDollar(curve[tenor], TENORS[tenor], curve[tenor]);
};

export interface PooledMargin {
  /** Haircuts plus initial margin the fund must post at the open. */
  need: number;
  /** Free cash plus unencumbered 2y notes at their repo value. */
  liquid: number;
  buffer: number;
  /** Parallel rise in yields the buffer absorbs; Infinity with no net rate risk. */
  holdsBp: number;
}

/** The fund's pooled margin at the open, with each member's applied weights (spec: one collateral pool per fund). */
export function pooledMargin(members: ReadonlyArray<{ capital: number; weights: SleeveWeights }>, curve: Curve, stress: number, costs: Costs): PooledMargin {
  const long: BondNotionals = zeroNotionals();
  const short: BondNotionals = zeroNotionals();
  let im = 0;
  let capital = 0;
  for (const m of members) {
    capital += m.capital;
    for (const k of BOND_KEYS) {
      long[k] += Math.max(0, m.weights[k]) * m.capital;
      short[k] += Math.max(0, -m.weights[k]) * m.capital;
    }
    im += initialMarginUsd(m.weights.equityFutures * m.capital, steepenerLegNotionals(m.weights.steepener, m.capital, curve));
  }
  const layout = collateralLayout(long, short, capital);
  const need = haircutsPosted(layout, stress, costs.repoHaircut) + im;
  const liquid = liquidCollateral(layout, stress, costs.repoHaircut);
  const buffer = liquid - need;
  const dv01 = { w2: dv01Usd(curve, "w2", 1), w10: dv01Usd(curve, "w10", 1), w30: dv01Usd(curve, "w30", 1) };
  return { need, liquid, buffer, holdsBp: bufferCapacityBp(layout, buffer, dv01) };
}

export { checkAllocation, MANDATES, REPO_HAIRCUT };

/** "+120bp", or a floor when the buffer covers far more than any round moves. */
export const holdsText = (bp: number): string => (!Number.isFinite(bp) ? "any rise" : bp > 300 ? "more than +300bp" : `+${Math.floor(bp)}bp`);
export type { Role, Curve };

/** One grid step per instrument, in weight units. */
export const STEP: Record<keyof SleeveWeights, number> = { w2: 0.05, w10: 0.05, w30: 0.05, equityFutures: 0.05, steepener: 0.25 };
