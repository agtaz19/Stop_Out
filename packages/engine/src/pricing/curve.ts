import { BP } from "../core/units.ts";

/** FRED tenors the game prices on, in years. */
export const TENORS = { "3m": 0.25, "2y": 2, "5y": 5, "10y": 10, "30y": 30 } as const;
export type TenorKey = keyof typeof TENORS;

/** A Treasury curve as decimal yields at the five game tenors. */
export type Curve = Readonly<Record<TenorKey, number>>;

const ORDER: readonly TenorKey[] = ["3m", "2y", "5y", "10y", "30y"];

/**
 * Yield at maturity `years`, linear in maturity between tenors and flat
 * beyond the ends (spec: Engine spec, Instrument returns).
 */
export function yieldAt(curve: Curve, years: number): number {
  if (!(years > 0)) throw new RangeError(`maturity must be positive, got ${years}`);
  const first = ORDER[0]!;
  const last = ORDER[ORDER.length - 1]!;
  if (years <= TENORS[first]) return curve[first];
  if (years >= TENORS[last]) return curve[last];
  for (let i = 1; i < ORDER.length; i += 1) {
    const lo = ORDER[i - 1]!;
    const hi = ORDER[i]!;
    if (years <= TENORS[hi]) {
      const w = (years - TENORS[lo]) / (TENORS[hi] - TENORS[lo]);
      return curve[lo] + w * (curve[hi] - curve[lo]);
    }
  }
  return curve[last];
}

/** The curve with every tenor moved by the same number of basis points. */
export function shiftCurve(curve: Curve, offsetBp: number): Curve {
  const out = {} as Record<TenorKey, number>;
  for (const k of ORDER) out[k] = curve[k] + offsetBp * BP;
  return out;
}
