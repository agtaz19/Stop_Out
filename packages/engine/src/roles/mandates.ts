import { dv01PerDollar, modifiedDuration } from "../pricing/bond.ts";
import { type Curve, TENORS } from "../pricing/curve.ts";
import { type SleeveWeights, steepenerLegDv01 } from "../pricing/instruments.ts";
import { initialMarginUsd, legNotionalFromDv01 } from "../risk/margin.ts";
import { bufferCapacityBp, collateralLayout, marginBuffer } from "../risk/collateral.ts";

export type Role = "macro" | "bank" | "pension" | "balanced";

export interface Mandate {
  /**
   * Risk budget tau per 3-month round: about 55% of the active risk of the
   * largest duration bet the role's limits allow (docs/CALIBRATION.md), so an
   * equal share of each role's room ranks equally.
   */
  tau: number;
  grossMax: number | null;
  /** DV01 limit per $100M of capital, in dollars. */
  dv01Per100M: number | null;
  /** Limit on the funded bond weight (sum of 2y, 10y, 30y). */
  bondsMax: number;
  allowShortBonds: boolean;
  equityRange: readonly [number, number];
  steepener: boolean;
  /** Per-instrument ranges (balanced: within 20pp of benchmark). */
  ranges?: Partial<Record<keyof SleeveWeights, readonly [number, number]>>;
  /** Whether the role may borrow in repo (negative cash). */
  repo: boolean;
}

/** Role limits from the spec's Desk roles table and fund cards. */
export const MANDATES: Readonly<Record<Role, Mandate>> = {
  macro: {
    tau: 0.06, grossMax: 5, dv01Per100M: 300_000, bondsMax: 5, allowShortBonds: true,
    equityRange: [-2, 2], steepener: true, repo: true,
  },
  bank: {
    tau: 0.01, grossMax: null, dv01Per100M: 100_000, bondsMax: 1, allowShortBonds: false,
    equityRange: [0, 0], steepener: false, repo: false,
  },
  pension: {
    tau: 0.0175, grossMax: null, dv01Per100M: null, bondsMax: 1.5, allowShortBonds: false,
    equityRange: [0, 0.5], steepener: false, repo: true,
  },
  balanced: {
    tau: 0.0125, grossMax: null, dv01Per100M: null, bondsMax: 1, allowShortBonds: false,
    equityRange: [0.4, 0.8], steepener: false, repo: false,
    ranges: { w2: [0, 0.2], w10: [0.2, 0.6], w30: [0, 0.2] },
  },
};

export interface AllocationCheck {
  ok: boolean;
  violations: string[];
  dv01Per100M: number;
  gross: number;
  initialMargin: number;
  /** Collateral pool buffer at the open, in dollars (negative: the book cannot be margined). */
  marginBuffer: number;
  /** Parallel rise in yields, in bp, the buffer absorbs at a constant VIX (Infinity when a rise costs nothing). */
  bufferBp: number;
}

/** Shown when cash and 2y notes cannot cover haircuts and initial margin. */
export const MARGIN_VIOLATION = "not enough cash or 2y notes to post margin";

const pct = (x: number): string => `${Math.round(x * 100)}%`;

/**
 * Validate a sleeve allocation against its role's limits and the initial
 * collateral pool (cash and unencumbered 2y notes must cover repo haircuts
 * and initial margin at the given stress multiplier). The phone runs this
 * as the player types and the server runs it again at lock.
 */
export function checkAllocation(role: Role, w: SleeveWeights, capital: number, curve: Curve, stress = 1): AllocationCheck {
  const m = MANDATES[role];
  const v: string[] = [];
  const bonds = w.w2 + w.w10 + w.w30;
  const cash = 1 - bonds;

  if (!m.allowShortBonds && (w.w2 < 0 || w.w10 < 0 || w.w30 < 0)) v.push("short bond positions are not allowed");
  if (bonds > m.bondsMax + 1e-12) v.push(`bond weight ${pct(bonds)} exceeds ${pct(m.bondsMax)}`);
  if (!m.repo && cash < -1e-12) v.push("this role cannot borrow in repo");
  if (w.equityFutures < m.equityRange[0] - 1e-12 || w.equityFutures > m.equityRange[1] + 1e-12) {
    v.push(`equity ${pct(w.equityFutures)} is outside ${pct(m.equityRange[0])} to ${pct(m.equityRange[1])}`);
  }
  if (!m.steepener && w.steepener !== 0) v.push("the steepener is not allowed for this role");
  for (const [k, range] of Object.entries(m.ranges ?? {}) as [keyof SleeveWeights, readonly [number, number]][]) {
    if (w[k] < range[0] - 1e-12 || w[k] > range[1] + 1e-12) v.push(`${k} ${pct(w[k])} is outside ${pct(range[0])} to ${pct(range[1])}`);
  }

  const dv01 =
    w.w2 * capital * dv01PerDollar(curve["2y"], TENORS["2y"], curve["2y"]) +
    w.w10 * capital * dv01PerDollar(curve["10y"], TENORS["10y"], curve["10y"]) +
    w.w30 * capital * dv01PerDollar(curve["30y"], TENORS["30y"], curve["30y"]);
  const dv01Per100M = (Math.abs(dv01) / capital) * 1e8;
  if (m.dv01Per100M !== null && dv01Per100M > m.dv01Per100M + 1e-6) {
    v.push(`DV01 $${Math.round(dv01Per100M / 1000)}k per $100M exceeds $${m.dv01Per100M / 1000}k`);
  }

  const legs = steepenerLegNotionals(w.steepener, capital, curve);
  const gross =
    Math.abs(w.w2) + Math.abs(w.w10) + Math.abs(w.w30) + Math.abs(w.equityFutures) + legs.reduce((s, n) => s + n, 0) / capital;
  if (m.grossMax !== null && gross > m.grossMax + 1e-12) v.push(`gross exposure ${gross.toFixed(2)}x exceeds ${m.grossMax}x`);

  const initialMargin = initialMarginUsd(w.equityFutures * capital, legs);
  const side = (sign: 1 | -1) => ({
    w2: Math.max(0, sign * w.w2) * capital, w10: Math.max(0, sign * w.w10) * capital, w30: Math.max(0, sign * w.w30) * capital,
  });
  const layout = collateralLayout(side(1), side(-1), capital);
  const buffer = marginBuffer(layout, initialMargin, stress);
  if (buffer < -1e-6) v.push(MARGIN_VIOLATION);
  const bufferBp = bufferCapacityBp(layout, buffer, {
    w2: dv01PerDollar(curve["2y"], TENORS["2y"], curve["2y"]),
    w10: dv01PerDollar(curve["10y"], TENORS["10y"], curve["10y"]),
    w30: dv01PerDollar(curve["30y"], TENORS["30y"], curve["30y"]),
  });

  return { ok: v.length === 0, violations: v, dv01Per100M, gross, initialMargin, marginBuffer: buffer, bufferBp };
}

/** Notionals of the steepener's 2y and 10y legs (empty when no steepener). */
export function steepenerLegNotionals(weight: number, capital: number, curve: Curve): number[] {
  if (weight === 0) return [];
  const dv01 = steepenerLegDv01(Math.abs(weight), capital);
  return [
    legNotionalFromDv01(dv01, modifiedDuration(curve["2y"], TENORS["2y"], curve["2y"])),
    legNotionalFromDv01(dv01, modifiedDuration(curve["10y"], TENORS["10y"], curve["10y"])),
  ];
}
