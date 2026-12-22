import { haircutRate, REPO_HAIRCUT } from "./margin.ts";

/**
 * Collateral pool (spec: Engine spec, Margin calls and stop-outs).
 *
 * A fund's capital buys its long bonds outright. Long bonds beyond capital
 * are financed in repo, the longest maturity first, and short positions are
 * borrowed in reverse repo. Both post a haircut. Bonds owned outright are
 * pledged to the fund's hedge and post no margin, except that unencumbered
 * 2y notes count as liquid collateral. The buffer is cash not spent on bonds
 * plus unencumbered 2y notes at their repo value, less haircuts and initial
 * margin. Variation margin is called on the repo-financed and short book,
 * on futures and the steepener, and on any rise in haircuts.
 */

export type BondKey = "w2" | "w10" | "w30";
export const BOND_KEYS: readonly BondKey[] = ["w2", "w10", "w30"];
/** Order in which long bonds beyond capital are financed in repo. */
export const REPO_ORDER: readonly BondKey[] = ["w30", "w10", "w2"];

export type BondNotionals = Record<BondKey, number>;
export type Haircuts = Readonly<Record<BondKey, number>>;

export const zeroNotionals = (): BondNotionals => ({ w2: 0, w10: 0, w30: 0 });

export interface CollateralLayout {
  capital: number;
  /** Long notional by tenor, in dollars. */
  long: BondNotionals;
  /** Short notional by tenor, in dollars (positive). */
  short: BondNotionals;
  /** Long notional financed in repo by tenor. */
  repo: BondNotionals;
  /** Long notional owned outright by tenor. */
  outright: BondNotionals;
  /** Cash not spent on long bonds; short-sale proceeds are held against the borrowed bond and excluded. */
  freeCash: number;
}

/** Split a book into outright and repo-financed holdings. */
export function collateralLayout(long: BondNotionals, short: BondNotionals, capital: number): CollateralLayout {
  const longTotal = long.w2 + long.w10 + long.w30;
  let excess = Math.max(0, longTotal - capital);
  const repo = zeroNotionals();
  for (const k of REPO_ORDER) {
    const take = Math.min(excess, long[k]);
    repo[k] = take;
    excess -= take;
  }
  const outright = zeroNotionals();
  for (const k of BOND_KEYS) outright[k] = long[k] - repo[k];
  return { capital, long: { ...long }, short: { ...short }, repo, outright, freeCash: Math.max(0, capital - longTotal) };
}

/** Haircuts posted at a stress multiplier, on repo-financed longs and on shorts. */
export function haircutsPosted(l: CollateralLayout, stress: number, base: Haircuts = REPO_HAIRCUT): number {
  return BOND_KEYS.reduce((s, k) => s + haircutRate(base[k], stress) * (l.repo[k] + l.short[k]), 0);
}

/** Liquid collateral: free cash plus unencumbered 2y notes at their repo value. */
export function liquidCollateral(l: CollateralLayout, stress: number, base: Haircuts = REPO_HAIRCUT): number {
  return l.freeCash + (1 - haircutRate(base.w2, stress)) * l.outright.w2;
}

/** Buffer at the open: liquid collateral less haircuts and initial margin. Negative means the book cannot be margined. */
export function marginBuffer(l: CollateralLayout, initialMargin: number, stress: number, base: Haircuts = REPO_HAIRCUT): number {
  return liquidCollateral(l, stress, base) - haircutsPosted(l, stress, base) - initialMargin;
}

/** P&L of the fund's bonds at one point of the path, split by side. */
export interface BondPathPnl {
  long: BondNotionals;
  short: BondNotionals;
}

/**
 * Margin called at one point of the path against the buffer at the open:
 * losses on futures and the steepener, losses on the repo-financed and short
 * book, the rise in haircuts, and any fall in the 2y collateral's value.
 */
export function marginCallAt(
  l: CollateralLayout,
  futuresPnl: number,
  bonds: BondPathPnl,
  stressOpen: number,
  stressNow: number,
  base: Haircuts = REPO_HAIRCUT,
): number {
  let repoBook = 0;
  for (const k of BOND_KEYS) {
    const financed = l.long[k] > 0 ? l.repo[k] / l.long[k] : 0;
    repoBook += financed * bonds.long[k] + bonds.short[k];
  }
  const haircutRise = haircutsPosted(l, stressNow, base) - haircutsPosted(l, stressOpen, base);
  const twoYearShare = l.long.w2 > 0 ? l.outright.w2 / l.long.w2 : 0;
  const collateralNow = (1 - haircutRate(base.w2, stressNow)) * (l.outright.w2 + twoYearShare * bonds.long.w2);
  const collateralOpen = (1 - haircutRate(base.w2, stressOpen)) * l.outright.w2;
  return Math.max(0, -futuresPnl) + Math.max(0, -repoBook) + Math.max(0, haircutRise) + Math.max(0, collateralOpen - collateralNow);
}

/**
 * Cash raised by closing all of one tenor at a stress multiplier: the
 * outright holding's value (the 2y's is already in the buffer) plus the
 * haircut released on its repo-financed and short positions.
 */
export function saleCapacity(l: CollateralLayout, k: BondKey, stress: number, base: Haircuts = REPO_HAIRCUT): number {
  return (k === "w2" ? 0 : l.outright[k]) + haircutRate(base[k], stress) * (l.repo[k] + l.short[k]);
}

/**
 * Parallel move in yields, in bp and in the direction that hurts, that the
 * buffer absorbs at a constant VIX. `dv01` is each tenor's dollar value of a
 * basis point per dollar of notional. Infinity when the margined book and
 * its 2y collateral carry no net rate risk.
 */
export function bufferCapacityBp(l: CollateralLayout, buffer: number, dv01: Readonly<BondNotionals>): number {
  let perBp = dv01.w2 * l.outright.w2;
  for (const k of BOND_KEYS) perBp += dv01[k] * (l.repo[k] - l.short[k]);
  if (Math.abs(perBp) < 1e-9) return Number.POSITIVE_INFINITY;
  return Math.max(0, buffer) / Math.abs(perBp);
}
