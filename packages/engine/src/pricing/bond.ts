/**
 * Semiannual Treasury pricing per 100 face. Yields and coupons are decimals,
 * maturities are in years. Cash flows sit on the bond's own coupon schedule,
 * counted back from maturity, so fractional periods price exactly.
 */

const FREQ = 2;

function couponTimes(yearsToMaturity: number): number[] {
  const step = 1 / FREQ;
  const times: number[] = [];
  for (let t = yearsToMaturity; t > 1e-9; t -= step) times.push(t);
  return times.reverse();
}

/** Full (dirty) price: present value of all remaining cash flows. */
export function dirtyPrice(coupon: number, yearsToMaturity: number, ytm: number): number {
  if (!(yearsToMaturity > 0)) throw new RangeError("maturity must be positive");
  const perPeriod = (100 * coupon) / FREQ;
  let pv = 0;
  for (const t of couponTimes(yearsToMaturity)) {
    const cf = perPeriod + (Math.abs(t - yearsToMaturity) < 1e-9 ? 100 : 0);
    pv += cf / (1 + ytm / FREQ) ** (FREQ * t);
  }
  return pv;
}

/** Interest accrued since the last coupon date. */
export function accruedInterest(coupon: number, yearsToMaturity: number): number {
  const firstCoupon = couponTimes(yearsToMaturity)[0] ?? yearsToMaturity;
  const elapsedFraction = 1 - firstCoupon * FREQ;
  return ((100 * coupon) / FREQ) * Math.max(0, elapsedFraction);
}

/** Quoted (clean) price. */
export function cleanPrice(coupon: number, yearsToMaturity: number, ytm: number): number {
  return dirtyPrice(coupon, yearsToMaturity, ytm) - accruedInterest(coupon, yearsToMaturity);
}

/**
 * Return on a bond bought at par for one round (spec: Engine spec,
 * Instrument returns):
 *
 *   r = [ P(c, n - dt, y1) + 100 c dt ] / 100 - 1,  c = y0
 *
 * `y1` is the end-of-window yield at the bond's remaining maturity n - dt.
 * The result captures carry, roll-down, duration, and convexity together.
 */
export function parBondRoundReturn(maturity: number, dtYears: number, y0: number, y1AtRemaining: number): number {
  if (!(dtYears > 0) || dtYears >= maturity) throw new RangeError("need 0 < dt < maturity");
  const price = cleanPrice(y0, maturity - dtYears, y1AtRemaining);
  return (price + 100 * y0 * dtYears) / 100 - 1;
}

/** Modified duration by central difference on the dirty price. */
export function modifiedDuration(coupon: number, yearsToMaturity: number, ytm: number, h = 1e-5): number {
  const p = dirtyPrice(coupon, yearsToMaturity, ytm);
  return (dirtyPrice(coupon, yearsToMaturity, ytm - h) - dirtyPrice(coupon, yearsToMaturity, ytm + h)) / (2 * h * p);
}

/** Convexity by central difference on the dirty price. */
export function convexity(coupon: number, yearsToMaturity: number, ytm: number, h = 1e-4): number {
  const p = dirtyPrice(coupon, yearsToMaturity, ytm);
  const up = dirtyPrice(coupon, yearsToMaturity, ytm + h);
  const down = dirtyPrice(coupon, yearsToMaturity, ytm - h);
  return (up + down - 2 * p) / (h * h * p);
}

/** Dollar value of a basis point per dollar of par-bond notional. */
export function dv01PerDollar(coupon: number, yearsToMaturity: number, ytm: number): number {
  return modifiedDuration(coupon, yearsToMaturity, ytm) * 1e-4;
}
