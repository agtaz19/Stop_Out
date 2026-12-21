import { cleanPrice } from "../pricing/bond.ts";
import { type Curve, TENORS, yieldAt } from "../pricing/curve.ts";
import type { BondTenor } from "../pricing/instruments.ts";
import { DEPOSIT_RUN_SHARE } from "./events.ts";

/**
 * A held-to-maturity lot: bought at par, carried at cost, accruing its
 * coupon, aging toward maturity, and never sold by choice (spec: Engine spec,
 * Bank treasury: deposit run).
 */
export interface HtmLot {
  tenor: BondTenor;
  /** Coupon = the yield at purchase, as a decimal. */
  coupon: number;
  /** Face value in dollars; book value equals face for par purchases. */
  face: number;
  /** Years left to maturity. */
  remaining: number;
}

export type HtmBook = readonly HtmLot[];

/** Book new HTM purchases at par on the given curve. */
export function bookHtmPurchases(book: HtmBook, purchases: Partial<Record<BondTenor, number>>, curve: Curve): HtmLot[] {
  const out = [...book];
  for (const [tenor, face] of Object.entries(purchases) as [BondTenor, number][]) {
    if (face > 0) out.push({ tenor, coupon: curve[tenor], face, remaining: TENORS[tenor] });
  }
  return out;
}

export const htmBookValue = (book: HtmBook): number => book.reduce((s, l) => s + l.face, 0);

/** Coupon income over the round, credited at cost. */
export function htmIncome(book: HtmBook, dtYears: number): number {
  return book.reduce((s, l) => s + l.face * l.coupon * Math.min(dtYears, Math.max(0, l.remaining)), 0);
}

/** Market value of each lot, marked on the curve at its remaining maturity. */
export function htmMarketValue(book: HtmBook, curve: Curve): number {
  return book.reduce((s, l) => s + (l.remaining > 0 ? (l.face * cleanPrice(l.coupon, l.remaining, yieldAt(curve, l.remaining))) / 100 : l.face), 0);
}

/** Unrealized HTM P&L U: market value minus book value. Shown to the bank's own players only. */
export function htmUnrealized(book: HtmBook, curve: Curve): number {
  return htmMarketValue(book, curve) - htmBookValue(book);
}

/** Age every lot by dt; lots that reach maturity repay their face to cash. */
export function ageHtmBook(book: HtmBook, dtYears: number): { book: HtmLot[]; matured: number } {
  let matured = 0;
  const out: HtmLot[] = [];
  for (const l of book) {
    const remaining = l.remaining - dtYears;
    if (remaining <= 1e-9) matured += l.face;
    else out.push({ ...l, remaining });
  }
  return { book: out, matured };
}

export interface DepositRunInput {
  /** Total bank capital at end-of-round prices (AFS at market, HTM at cost). */
  capital: number;
  cash: number;
  afsValue: number;
  book: HtmBook;
  curve: Curve;
  share?: number;
}

export interface DepositRunResult {
  withdrawn: number;
  fromCash: number;
  fromAfs: number;
  fromHtm: number;
  /** Loss made real by selling HTM lots below cost (negative = loss). */
  realizedHtm: number;
  book: HtmLot[];
}

/**
 * A deposit run withdraws a share of capital, paid from cash first, then AFS
 * bonds, then HTM lots pro rata. Selling HTM lots realizes their share of the
 * hidden loss. The withdrawal itself is a capital flow, not a return.
 */
export function executeDepositRun(input: DepositRunInput): DepositRunResult {
  const withdrawn = (input.share ?? DEPOSIT_RUN_SHARE) * input.capital;
  let need = withdrawn;
  const fromCash = Math.min(need, Math.max(0, input.cash));
  need -= fromCash;
  const fromAfs = Math.min(need, Math.max(0, input.afsValue));
  need -= fromAfs;

  const market = htmMarketValue(input.book, input.curve);
  const fraction = need > 0 && market > 0 ? Math.min(1, need / market) : 0;
  const fromHtm = fraction * market;
  const realizedHtm = fraction * (market - htmBookValue(input.book));
  const book = input.book.map((l) => ({ ...l, face: l.face * (1 - fraction) })).filter((l) => l.face > 1e-6);
  return { withdrawn, fromCash, fromAfs, fromHtm, realizedHtm, book };
}

/** Final reveal: every HTM lot is marked to market, so hidden losses come back. */
export function finalHtmMark(book: HtmBook, curve: Curve): number {
  return htmUnrealized(book, curve);
}
