import type { Rng } from "../core/rng.ts";

export interface OffsetRule {
  minBp: number;
  maxBp: number;
  /** The shifted 3m bill may not fall below this, in bp. */
  minShiftedBillBp: number;
}

export const DEFAULT_OFFSET_RULE: OffsetRule = { minBp: 50, maxBp: 150, minShiftedBillBp: 5 };

/**
 * Hidden per-episode curve offset in bp (spec: Engine spec, Episode blinding):
 *
 *   o ~ Uniform([-150, -50] U [50, 150]),  o >= 5 - min y3m
 *
 * `minBillBp` is the lowest 3m bill yield, in bp, over the window and the
 * trailing year. Allowed values are drawn uniformly over the remaining range.
 */
export function drawCurveOffsetBp(rng: Rng, minBillBp: number, rule: OffsetRule = DEFAULT_OFFSET_RULE): number {
  const floor = rule.minShiftedBillBp - minBillBp;
  const intervals: Array<[number, number]> = [
    [-rule.maxBp, -rule.minBp],
    [rule.minBp, rule.maxBp],
  ]
    .map(([a, b]) => [Math.max(a!, floor), b!] as [number, number])
    .filter(([a, b]) => b > a);
  const total = intervals.reduce((s, [a, b]) => s + (b - a), 0);
  if (total <= 0) throw new RangeError(`no offset satisfies the bill floor (min bill ${minBillBp}bp)`);
  let u = rng.next() * total;
  for (const [a, b] of intervals) {
    if (u < b - a) return a + u;
    u -= b - a;
  }
  const last = intervals[intervals.length - 1]!;
  return last[1];
}
