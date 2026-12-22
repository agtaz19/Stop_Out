import type { Rng } from "../core/rng.ts";
import { BP } from "../core/units.ts";
import { type AgentMarketState, ARCHETYPES, generateAgentBids } from "../agents/auctionAgents.ts";
import type { MarketWindow } from "../market/window.ts";
import { cleanPrice } from "../pricing/bond.ts";
import type { Curve } from "../pricing/curve.ts";
import type { SleeveWeights } from "../pricing/instruments.ts";
import { checkAllocation, MANDATES, type Role } from "../roles/mandates.ts";
import type { Tier } from "../risk/limits.ts";
import type { SleeveState } from "../round/resolveFund.ts";
import { type AuctionResult, type BidderClass, clearAuction, type CompetitiveBid } from "./clear.ts";

export interface AuctionRules {
  offeringShareOfAum: number;
  offeringMinUsd: number;
  awardCap: number;
  dealerObligationBp: number;
  nonCompetitiveMaxUsd: number;
  /** Non-competitive bids together fill at most this share of the offering; matters in very large sessions. */
  nonCompetitiveShareMax: number;
  maxCompetitiveBids: number;
  tailImpactKappa: number;
  /** Scales every non-dealer agent's demand: below 1 makes auctions harder to clear, above 1 easier. */
  agentDemandScale: number;
  /**
   * Auction tone: a shock shared by all non-dealer agents in an auction,
   * moving their demand (log-size sigma) and their yields (bp per sigma).
   */
  demandToneSigma: number;
  toneSpreadBp: number;
  /** House dealer agents, who share the dealer obligation with large human funds. */
  houseDealers: number;
}

/** Auction rules from config/session_default.yaml (auction block). A session plan may override them. */
export const AUCTION_RULES: Readonly<AuctionRules> = {
  offeringShareOfAum: 0.2,
  offeringMinUsd: 500e6,
  awardCap: 0.35,
  dealerObligationBp: 3,
  nonCompetitiveMaxUsd: 10e6,
  nonCompetitiveShareMax: 0.3,
  maxCompetitiveBids: 3,
  tailImpactKappa: 0.5,
  agentDemandScale: 1,
  demandToneSigma: 0.3,
  toneSpreadBp: 1,
  houseDealers: ARCHETYPES.houseDealer.count,
};

/** Agent archetypes with non-dealer demand scaled; the house dealers' backstop is unchanged. */
export function scaledArchetypes(scale: number): typeof ARCHETYPES {
  if (scale === 1) return ARCHETYPES;
  return Object.fromEntries(
    Object.entries(ARCHETYPES).map(([k, a]) => [k, k === "houseDealer" ? a : { ...a, demandMultiple: a.demandMultiple * scale }]),
  ) as unknown as typeof ARCHETYPES;
}

/** Small funds bid through a dealer (indirect), mid funds directly, large funds as primary dealers. */
export const classForTier = (tier: Tier): BidderClass => (tier === "small" ? "indirect" : tier === "mid" ? "direct" : "dealer");

/** Offering size: 20% of total human fund capital, with a $500M minimum. */
export const offeringSize = (humanCapital: number, rules = AUCTION_RULES): number =>
  Math.max(rules.offeringMinUsd, rules.offeringShareOfAum * humanCapital);

/** A fund bids competitively or non-competitively in an auction, never both. */
export type PlayerAuctionBid =
  | { fundId: string; mode: "competitive"; bids: Array<{ yield: number; size: number }> }
  | { fundId: string; mode: "noncompetitive"; size: number };

export const bidTotal = (b: PlayerAuctionBid): number =>
  b.mode === "noncompetitive" ? b.size : b.bids.reduce((s, x) => s + x.size, 0);

export interface BidContext {
  role: Role;
  tier: Tier;
  capital: number;
  /** The fund's current holdings, capital-weighted across members. */
  holdings: SleeveWeights;
  curve: Curve;
  whenIssued: number;
  offering: number;
  /** Large human funds in this auction; they share the dealer obligation with the house dealers. */
  largeFunds: number;
}

/** Holdings after `size` of new 10y is paid for in cash. */
const withTenYear = (h: SleeveWeights, size: number, capital: number): SleeveWeights => ({ ...h, w10: h.w10 + size / capital });

/**
 * Limits that buying `size` of new 10y, paid in cash, would break. Only
 * limits an award can push against are checked, and only when the award
 * makes them worse, so a fund that starts below a floor (a balanced fund
 * still in cash, say) can still bid. The result is monotone in `size`.
 */
export function fillBreaches(role: Role, holdings: SleeveWeights, size: number, capital: number, curve: Curve): string[] {
  const m = MANDATES[role];
  const before = checkAllocation(role, holdings, capital, curve);
  const w = withTenYear(holdings, size, capital);
  const after = checkAllocation(role, w, capital, curve);
  const bonds = w.w2 + w.w10 + w.w30;
  const cash = 1 - bonds;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const v: string[] = [];
  if (bonds > m.bondsMax + 1e-12) v.push(`bond weight ${pct(bonds)} exceeds ${pct(m.bondsMax)}`);
  if (!m.repo && cash < -1e-12) v.push("this role cannot borrow in repo");
  const tenMax = m.ranges?.w10?.[1];
  if (tenMax !== undefined && w.w10 > tenMax + 1e-12) v.push(`w10 ${pct(w.w10)} exceeds ${pct(tenMax)}`);
  if (m.dv01Per100M !== null && after.dv01Per100M > m.dv01Per100M + 1e-6 && after.dv01Per100M > before.dv01Per100M) {
    v.push(`DV01 $${Math.round(after.dv01Per100M / 1000)}k per $100M exceeds $${m.dv01Per100M / 1000}k`);
  }
  if (m.grossMax !== null && after.gross > m.grossMax + 1e-12 && after.gross > before.gross) {
    v.push(`gross exposure ${after.gross.toFixed(2)}x exceeds ${m.grossMax}x`);
  }
  const imMsg = "not enough cash to post initial margin";
  if (after.violations.includes(imMsg) && !before.violations.includes(imMsg)) v.push(imMsg);
  return v;
}

/**
 * Largest award the fund could take without breaking its limits, searched
 * up to `upTo`. Zero when even a small award would break them. The phone
 * shows this as the bid ceiling.
 */
export function maxFeasibleAward(ctx: Omit<BidContext, "whenIssued" | "offering" | "largeFunds" | "tier">, upTo: number): number {
  const ok = (size: number) => fillBreaches(ctx.role, ctx.holdings, size, ctx.capital, ctx.curve).length === 0;
  if (ok(upTo)) return upTo;
  if (!ok(Math.min(upTo, 1e3))) return 0;
  let lo = 0;
  let hi = upTo;
  for (let i = 0; i < 50; i += 1) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo / 1e3) * 1e3; // whole thousands, so the ceiling itself always passes
}

/**
 * The dealer obligation of a large fund: its pro-rata share of the offering
 * among large human funds and the house dealers, within 3bp of WI, reduced
 * to what its limits allow.
 */
export function dealerObligation(ctx: BidContext, rules = AUCTION_RULES): number {
  if (ctx.tier !== "large") return 0;
  const proRata = Math.min(ctx.offering / (ctx.largeFunds + rules.houseDealers), rules.awardCap * ctx.offering);
  return maxFeasibleAward(ctx, proRata);
}

const onTenthBp = (y: number): boolean => Math.abs(y / BP * 10 - Math.round(y / BP * 10)) < 1e-6;

/**
 * Check a fund's bid against the auction rules (spec: Auctions). Sizes are
 * checked against the fund's limits as if every bid were filled in full.
 */
export function validateAuctionBid(bid: PlayerAuctionBid, ctx: BidContext, rules = AUCTION_RULES): { ok: boolean; violations: string[] } {
  const v: string[] = [];
  if (bid.mode === "noncompetitive") {
    if (ctx.tier === "large") v.push("large funds must bid competitively");
    if (!(bid.size > 0)) v.push("a non-competitive bid needs a positive size");
    if (bid.size > rules.nonCompetitiveMaxUsd + 1e-6) v.push(`non-competitive bids are limited to $${rules.nonCompetitiveMaxUsd / 1e6}M`);
  } else {
    if (bid.bids.length === 0) v.push("a competitive bid needs at least one yield and size");
    if (bid.bids.length > rules.maxCompetitiveBids) v.push(`at most ${rules.maxCompetitiveBids} competitive bids`);
    for (const b of bid.bids) {
      if (!(b.size > 0)) v.push("every bid needs a positive size");
      if (!Number.isFinite(b.yield) || b.yield <= 0) v.push("every bid needs a positive yield");
      else if (!onTenthBp(b.yield)) v.push("yields are quoted to 0.1bp");
    }
    if (ctx.tier === "large") {
      const near = bid.bids.filter((b) => b.yield <= ctx.whenIssued + rules.dealerObligationBp * BP + 1e-12).reduce((s, b) => s + b.size, 0);
      const owed = dealerObligation(ctx, rules);
      if (near < owed - 1) {
        v.push(`dealer obligation: bid at least $${(owed / 1e6).toFixed(1)}M within ${rules.dealerObligationBp}bp of when-issued`);
      }
    }
  }
  const total = bidTotal(bid);
  if (total > 0) {
    for (const x of fillBreaches(ctx.role, ctx.holdings, total, ctx.capital, ctx.curve)) v.push(`if fully filled: ${x}`);
  }
  return { ok: v.length === 0, violations: v };
}

export interface RoundAuctionInput {
  offering: number;
  whenIssued: number;
  playerBids: ReadonlyArray<{ tier: Tier; bid: PlayerAuctionBid }>;
  agentState: AgentMarketState;
  rng: Rng;
  kappa?: number;
}

export interface RoundAuctionResult {
  result: AuctionResult;
  /** Face awarded to each human fund. */
  playerAwards: Record<string, number>;
  /** Move in the secondary 10y caused by the auction: kappa times the tail, in bp. */
  tailImpactBp: number;
}

export const playerBidder = (fundId: string): string => `fund:${fundId}`;

/** Clear one 10y auction: player bids together with the seeded agent bids. */
export function runRoundAuction(input: RoundAuctionInput, rules = AUCTION_RULES): RoundAuctionResult {
  const competitive: CompetitiveBid[] = [];
  const nonCompetitive: Array<{ bidder: string; size: number }> = [];
  for (const { tier, bid } of input.playerBids) {
    const bidder = playerBidder(bid.fundId);
    if (bid.mode === "noncompetitive") nonCompetitive.push({ bidder, size: bid.size });
    else for (const b of bid.bids) competitive.push({ bidder, bidderClass: classForTier(tier), yield: b.yield, size: b.size });
  }
  competitive.push(
    ...generateAgentBids(input.offering, input.whenIssued, input.agentState, input.rng, scaledArchetypes(rules.agentDemandScale), { sizeSigma: rules.demandToneSigma, spreadBp: rules.toneSpreadBp }),
  );

  const result = clearAuction({
    offering: input.offering,
    whenIssued: input.whenIssued,
    competitive,
    nonCompetitive,
    awardCap: rules.awardCap,
    nonCompetitiveMax: rules.nonCompetitiveMaxUsd,
    nonCompetitiveShareMax: rules.nonCompetitiveShareMax,
  });
  const playerAwards: Record<string, number> = {};
  for (const { bid } of input.playerBids) {
    const amount = result.awards[playerBidder(bid.fundId)] ?? 0;
    if (amount > 0) playerAwards[bid.fundId] = amount;
  }
  const kappa = input.kappa ?? rules.tailImpactKappa;
  return { result, playerAwards, tailImpactBp: Number.isNaN(result.tailBp) ? 0 : kappa * result.tailBp };
}

/**
 * Move the secondary 10y by the auction's tail impact for the whole round.
 * v1 treats the concession as persistent: start and end move together, so
 * the round's 10y return barely changes and the forecast outcome moves with
 * the market.
 */
export function applyTailImpact(window: MarketWindow, impactBp: number): MarketWindow {
  if (impactBp === 0) return window;
  return {
    ...window,
    days: window.days.map((d) => ({ ...d, curve: { ...d.curve, "10y": d.curve["10y"] + impactBp * BP } })),
  };
}

export interface Award {
  /** Face amount, paid at par. */
  notional: number;
  /** The auction's single price, as a yield; it is also the new bond's coupon. */
  stopOut: number;
}

/**
 * Value of a new 10y bought at the stop-out, at the secondary yield where
 * trading opens. Positive when the auction tailed (stop-out above market).
 * v1 sets the coupon to the stop-out, so the bond is bought at par.
 */
export const awardEntryGainUsd = (a: Award, marketYield: number): number =>
  a.notional * (cleanPrice(a.stopOut, 10, marketYield) / 100 - 1);

/**
 * A member's sleeve once awarded bonds land, before trading opens: the bonds
 * are paid for in cash at par and held at market value, so capital rises by
 * the entry gain and every other dollar position is unchanged. Index and
 * peak are left to the round, which counts the gain in its return.
 */
export function awardedSleeve(sleeve: SleeveState, award: Award, marketYield: number): { sleeve: SleeveState; gainUsd: number } {
  if (award.notional <= 0) return { sleeve, gainUsd: 0 };
  const gainUsd = awardEntryGainUsd(award, marketYield);
  const K = sleeve.capital;
  const K1 = K + gainUsd;
  const k = K / K1;
  const w = sleeve.weights;
  const value = award.notional + gainUsd;
  return {
    gainUsd,
    sleeve: {
      ...sleeve,
      capital: K1,
      weights: { w2: w.w2 * k, w10: (w.w10 * K + value) / K1, w30: w.w30 * k, equityFutures: w.equityFutures * k, steepener: w.steepener * k },
    },
  };
}

/** Split a fund's award across members in proportion to capital (the default when the desk head does not assign it). */
export function proRataAssignment(award: number, sleeves: ReadonlyArray<SleeveState>): Record<string, number> {
  const total = sleeves.reduce((s, x) => s + x.capital, 0);
  return Object.fromEntries(sleeves.map((s) => [s.memberId, total > 0 ? (award * s.capital) / total : award / sleeves.length]));
}

/**
 * Check the desk head's assignment of awarded bonds: it must cover the whole
 * award, name only fund members, and leave every member within limits.
 */
export function validateAssignment(
  role: Role,
  award: number,
  byMember: Readonly<Record<string, number>>,
  sleeves: Readonly<Record<string, SleeveState>>,
  curve: Curve,
): { ok: boolean; violations: string[] } {
  const v: string[] = [];
  const sum = Object.values(byMember).reduce((s, x) => s + x, 0);
  if (Math.abs(sum - award) > 1) v.push(`assigned $${Math.round(sum)} of an award of $${Math.round(award)}`);
  for (const [memberId, amount] of Object.entries(byMember)) {
    const s = sleeves[memberId];
    if (!s) {
      v.push(`${memberId} is not a member of this fund`);
      continue;
    }
    if (amount < 0) v.push(`${memberId}: a negative assignment`);
    else if (amount > 0) {
      for (const x of fillBreaches(role, s.weights, amount, s.capital, curve)) v.push(`${memberId}: ${x}`);
    }
  }
  return { ok: v.length === 0, violations: v };
}
