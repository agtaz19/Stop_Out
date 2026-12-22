import type { Rng } from "../core/rng.ts";
import { BP } from "../core/units.ts";
import { type BidContext, dealerObligation, maxFeasibleAward, type PlayerAuctionBid, validateAuctionBid } from "../auctions/roundAuction.ts";
import { benchmarkWeights } from "../agents/houseFunds.ts";
import type { Curve } from "../pricing/curve.ts";
import type { SleeveWeights } from "../pricing/instruments.ts";
import { checkAllocation, MANDATES, MARGIN_VIOLATION, type Role } from "../roles/mandates.ts";
import type { Tier } from "../risk/limits.ts";

/**
 * Bot strategies for calibration. Passive bots hold their benchmark;
 * momentum and carry follow simple rules; random bots pick a tilt at random;
 * informed bots get a noisy signal of the round's 10y direction, standing in
 * for a skilled player; gamblers take maximum risk on a coin flip.
 */
export type Strategy = "passive" | "momentum" | "carry" | "random" | "informed" | "gambler";

export const STRATEGIES: readonly Strategy[] = ["passive", "momentum", "carry", "random", "informed", "gambler"];

export const DEFAULT_STRATEGY_MIX: Readonly<Record<Strategy, number>> = {
  passive: 0.2,
  momentum: 0.15,
  carry: 0.15,
  random: 0.2,
  informed: 0.2,
  gambler: 0.1,
};

export interface BotView {
  role: Role;
  /** The curve where the round opens (blinded levels). */
  curve: Curve;
  /** Last round's 10y change, in bp (0 in the first round). */
  lastTenYearChangeBp: number;
  dtYears: number;
  /** The informed bot's read of this round's 10y direction: +1 up, -1 down. */
  signal: 1 | -1;
  rng: Rng;
  /** Trading-cost stress multiplier at the open (VIX / 20, from 1 to 4); haircuts scale with it. Default 1. */
  stress?: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const NONE: SleeveWeights = { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 };

/** A tilt t in [-1, 1] away from the role's benchmark; positive means long duration. */
function tiltWeights(role: Role, t: number, gamble: boolean, rng: Rng): SleeveWeights {
  switch (role) {
    case "macro":
      return gamble ? { ...NONE, w10: 3.4 * t, equityFutures: rng.next() < 0.5 ? 1.5 : -1.5 } : { ...NONE, w10: 3 * t };
    case "bank":
      // Banks cannot short: long duration moves 2s into 10s, short duration 10s into 2s.
      return t >= 0 ? { ...NONE, w2: 0.7 - 0.7 * t, w10: 0.3 + 0.7 * t } : { ...NONE, w2: 0.7 - 0.3 * t, w10: 0.3 + 0.3 * t };
    case "pension":
      return { ...NONE, w30: 1 + 0.45 * t };
    case "balanced":
      return { ...NONE, equityFutures: 0.6 - 0.2 * t, w10: 0.4 + 0.2 * t };
  }
}

/** The strategy's tilt for this round. */
export function strategyTilt(s: Strategy, v: BotView): number {
  const slope = (v.curve["10y"] - v.curve["2y"]) / BP;
  switch (s) {
    case "passive":
      return 0;
    case "momentum":
      return clamp(-v.lastTenYearChangeBp / 40, -1, 1);
    case "carry":
      return slope > 0 ? 0.5 : -0.3;
    case "random":
      return v.rng.uniform(-1, 1);
    case "informed":
      return -0.7 * v.signal; // yields expected to fall -> long duration
    case "gambler":
      return v.rng.next() < 0.5 ? -1 : 1;
  }
}

/**
 * Each member's own style on top of the strategy: small independent bets in
 * the instruments the role allows, so two bots with the same strategy do not
 * hold identical books. Real players differ in more than direction.
 */
export function styleNoise(role: Role, rng: Rng): SleeveWeights {
  const n = () => rng.normal();
  switch (role) {
    case "macro":
      return { ...NONE, w2: 0.4 * n(), w30: 0.25 * n(), equityFutures: 0.3 * n() };
    case "bank": {
      // A switch between tenors, so a bank at its bond limit stays inside it.
      const d = 0.1 * n();
      return { ...NONE, w2: -d, w10: d };
    }
    case "pension":
      return { ...NONE, w30: 0.05 * n(), equityFutures: Math.abs(0.1 * n()) };
    case "balanced":
      return { ...NONE, w2: Math.abs(0.05 * n()), w30: Math.abs(0.05 * n()), equityFutures: 0.05 * n(), w10: 0.05 * n() };
  }
}

/**
 * The parallel rise in yields, in bp, a bot's margin buffer is sized for.
 * Gamblers run thin buffers; everyone else sizes for a large selloff, as
 * pension funds have since 2022.
 */
export function bufferTargetBp(s: Strategy, rng: Rng): number {
  return s === "gambler" ? rng.uniform(20, 70) : rng.uniform(80, 250);
}

/** A member's target: the strategy's tilt plus member-level noise and style, scaled back until it fits the mandate. */
export function botTarget(s: Strategy, v: BotView, capital: number, memberNoise: number): SleeveWeights {
  if (s === "passive") return benchmarkWeights(v.role);
  const t = clamp(strategyTilt(s, v) + memberNoise, -1, 1);
  return fixedTiltTarget(v.role, t, capital, v.curve, v.rng, s === "gambler", styleNoise(v.role, v.rng), bufferTargetBp(s, v.rng), v.stress ?? 1);
}

/**
 * The weights for tilt t (plus an optional style), scaled back until they
 * fit the mandate, with 2y notes added as margin collateral when the book
 * needs a buffer of `bufferBp`.
 */
export function fixedTiltTarget(
  role: Role,
  tilt: number,
  capital: number,
  curve: Curve,
  rng: Rng,
  gamble = false,
  style: SleeveWeights = NONE,
  bufferBp = 0,
  stress = 1,
): SleeveWeights {
  const bench = benchmarkWeights(role);
  const base = tiltWeights(role, tilt, gamble, rng);
  for (let i = 0, f = 1; i < 14; i += 1, f *= 0.8) {
    const w = { ...NONE };
    for (const k of Object.keys(w) as (keyof SleeveWeights)[]) w[k] = bench[k] + f * (base[k] - bench[k] + style[k]);
    const c = checkAllocation(role, w, capital, curve, stress);
    if (c.ok && c.bufferBp >= bufferBp) return w;
    if (c.violations.every((v) => v === MARGIN_VIOLATION)) {
      const buffered = withBuffer(role, w, capital, curve, bufferBp, stress);
      if (buffered) return buffered;
    }
  }
  return bench;
}

/**
 * Move weight into 2y notes, 2 points at a time and out of the longest
 * holding once the bond limit binds, until the book can be margined and its
 * buffer absorbs `bufferBp`. Null when the mandate does not allow it.
 */
export function withBuffer(role: Role, w: SleeveWeights, capital: number, curve: Curve, bufferBp: number, stress = 1): SleeveWeights | null {
  const m = MANDATES[role];
  const bondCap = m.repo ? m.bondsMax : Math.min(m.bondsMax, 1);
  const x = { ...w };
  for (let i = 0; i < 60; i += 1) {
    const c = checkAllocation(role, x, capital, curve, stress);
    if (c.ok && c.bufferBp >= bufferBp) return x;
    if (c.violations.some((v) => v !== MARGIN_VIOLATION)) return null;
    x.w2 += 0.02;
    if (x.w2 + x.w10 + x.w30 > bondCap + 1e-12) {
      const k = x.w30 > 0 ? "w30" : x.w10 > 0 ? "w10" : null;
      if (k === null) return null;
      x[k] = Math.max(0, x[k] - 0.02);
    }
  }
  return null;
}

/**
 * When a bot submits, in ms from the start of trading: most players submit
 * in the last fifth of the timer, the rest spread across it.
 */
export function submissionTimeMs(timerSeconds: number, rng: Rng): number {
  const T = timerSeconds * 1000;
  return rng.next() < 0.6 ? T * rng.uniform(0.8, 1) : T * rng.uniform(0.1, 0.8);
}

/**
 * The fund's 80% interval for the round-end 10y, in decimal yield. Width
 * follows a 90bp annual volatility over the window; gamblers are
 * overconfident and informed bots lean with their signal.
 */
export function botForecast(s: Strategy, v: BotView): { lower: number; upper: number } {
  const half = 1.2816 * 0.009 * Math.sqrt(v.dtYears);
  const widthMult = { passive: 1, momentum: 1, carry: 1, random: v.rng.uniform(0.5, 1.5), informed: 0.9, gambler: 0.45 }[s];
  const lean = s === "informed" ? v.signal * 0.5 * half : s === "momentum" ? clamp(v.lastTenYearChangeBp * 0.3, -20, 20) * BP : 0;
  const center = v.curve["10y"] + lean;
  return { lower: center - half * widthMult, upper: center + half * widthMult };
}

const tenth = (bp: number) => Math.round(bp * 10) / 10;

/**
 * A fund's auction bid, or null if it sits out. Small funds split between
 * non-competitive and competitive bids; large funds always meet the dealer
 * obligation. Bids that fail the rules are dropped, as the server would.
 */
export function botAuctionBid(fundId: string, tier: Tier, ctx: BidContext, rng: Rng, participation = 0.7): PlayerAuctionBid | null {
  const owed = dealerObligation(ctx);
  if (tier !== "large" && rng.next() > participation) return null;
  const room = maxFeasibleAward(ctx, 0.3 * ctx.capital);
  let bid: PlayerAuctionBid;
  if (tier === "small" && rng.next() < 0.5) {
    const size = Math.floor(Math.min(10e6, 0.25 * ctx.capital, room) / 1e5) * 1e5;
    if (size <= 0) return null;
    bid = { fundId, mode: "noncompetitive", size };
  } else {
    const total = Math.max(owed, room * rng.uniform(0.2, 1));
    if (total <= 0) return null;
    const near = owed > 0 ? owed : total * rng.uniform(0.4, 1);
    const bids = [{ yield: ctx.whenIssued + tenth(rng.uniform(-1, 2.5)) * BP, size: near }];
    if (owed > 0) bids[0]!.yield = ctx.whenIssued + tenth(rng.uniform(0.5, 2.5)) * BP;
    if (total - near > 1e5) bids.push({ yield: ctx.whenIssued + tenth(rng.uniform(1, 4)) * BP, size: total - near });
    bid = { fundId, mode: "competitive", bids };
  }
  return validateAuctionBid(bid, ctx).ok ? bid : null;
}
