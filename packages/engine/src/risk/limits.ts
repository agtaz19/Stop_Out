import { MANDATES, type Role } from "../roles/mandates.ts";
/** Total-return drawdown that once set the stop; kept for reference. The stop now runs on active return. */
export const DRAWDOWN_STOP = 0.10;
/** The drawdown stop fires when a member's active return index falls this many tau below its peak. */
export const DRAWDOWN_STOP_TAU_MULTIPLE = 3;
export const DRAWDOWN_STOP_PENALTY = 20;
export const BLOW_UP_DRAWDOWN = 0.35;
export const BLOW_UP_PENALTY = 100;
export const RELAUNCH_SEED = 0.25;

/** Drawdown of a return index from its running peak, as a positive fraction. */
export function drawdown(peak: number, current: number): number {
  if (!(peak > 0)) throw new RangeError("peak must be positive");
  return Math.max(0, 1 - current / peak);
}

/**
 * Drawdown stop, checked on round-end marks of a member's active return
 * index (return less the benchmark's), at 3 tau for the role: 18% macro,
 * 6% bank, 9% pension, 4.5% balanced. Market moves a mandate forces on a
 * player do not trigger it; losing bets do.
 */
export function hitsDrawdownStop(peak: number, current: number, limit = DRAWDOWN_STOP): boolean {
  return drawdown(peak, current) >= limit - 1e-12;
}

/** Blow-up: fund index 35% below peak, or a margin shortfall beyond liquidation value. */
export function isBlowUp(peak: number, current: number, marginShortfall: number, liquidationValue: number): boolean {
  return drawdown(peak, current) >= BLOW_UP_DRAWDOWN - 1e-12 || marginShortfall > liquidationValue;
}

export type Tier = "small" | "mid" | "large";

/** Tier bands from the spec; sizes between bands take the lower tier. */
export const TIER_BANDS: Readonly<Record<Tier, readonly [number, number]>> = {
  small: [5e6, 25e6],
  mid: [50e6, 150e6],
  large: [250e6, 1e9],
};

export function tierForAum(aum: number): Tier {
  if (aum >= TIER_BANDS.large[0]) return "large";
  if (aum >= TIER_BANDS.mid[0]) return "mid";
  return "small";
}

/** Fund II seed capital and its tier after a blow-up. */
export function relaunch(originalCapital: number, seed = RELAUNCH_SEED): { capital: number; tier: Tier } {
  const capital = originalCapital * seed;
  return { capital, tier: tierForAum(capital) };
}

/** Log-uniform fund size within a tier band, rounded to $1M. */
export function drawFundSize(tier: Tier, uniform01: number): number {
  const [lo, hi] = TIER_BANDS[tier];
  const size = Math.exp(Math.log(lo) + uniform01 * (Math.log(hi) - Math.log(lo)));
  return Math.round(size / 1e6) * 1e6;
}

/** The active drawdown at which a role's drawdown stop fires. */
export function activeDrawdownLimit(role: Role): number {
  return DRAWDOWN_STOP_TAU_MULTIPLE * MANDATES[role].tau;
}
