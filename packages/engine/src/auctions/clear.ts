import { BP } from "../core/units.ts";

export type BidderClass = "dealer" | "direct" | "indirect";

export interface CompetitiveBid {
  bidder: string;
  bidderClass: BidderClass;
  /** Decimal yield, e.g. 0.04255. */
  yield: number;
  size: number;
}

export interface NonCompetitiveBid {
  bidder: string;
  size: number;
}

export interface AuctionInput {
  offering: number;
  whenIssued: number;
  competitive: readonly CompetitiveBid[];
  nonCompetitive: readonly NonCompetitiveBid[];
  /** No bidder is awarded more than this share of the offering. */
  awardCap?: number;
  nonCompetitiveMax?: number;
  /** Non-competitive bids together fill at most this share of the offering, prorated (default: no cap). */
  nonCompetitiveShareMax?: number;
}

export interface AuctionResult {
  stopOut: number;
  tailBp: number;
  bidToCover: number;
  /** Share of bids at the stop-out that were filled. */
  allottedAtHigh: number;
  accepted: number;
  unsold: number;
  awards: Record<string, number>;
  shares: Record<BidderClass | "nonCompetitive", number>;
}

const LEVEL_EPS = 1e-9;

/**
 * Single-price Treasury auction (spec: Treasury auctions). Non-competitive
 * bids fill first, in full up to the $10M limit, prorated if together they
 * pass their share cap. Competitive bids then fill
 * from the lowest yield up; everyone pays the stop-out, bids at the stop-out
 * are prorated, and no bidder receives more than the award cap.
 */
export function clearAuction(input: AuctionInput): AuctionResult {
  const cap = (input.awardCap ?? 0.35) * input.offering;
  const ncMax = input.nonCompetitiveMax ?? 10e6;
  const awards: Record<string, number> = {};
  const byClass: Record<BidderClass | "nonCompetitive", number> = { dealer: 0, direct: 0, indirect: 0, nonCompetitive: 0 };
  const capLeft = (b: string) => Math.max(0, cap - (awards[b] ?? 0));
  const give = (b: string, cls: BidderClass | "nonCompetitive", amount: number) => {
    if (amount <= 0) return;
    awards[b] = (awards[b] ?? 0) + amount;
    byClass[cls] += amount;
  };

  let remaining = input.offering;
  let tendered = 0;

  const nc = input.nonCompetitive.map((b) => ({ ...b, size: Math.min(Math.max(0, b.size), ncMax) }));
  const ncTotal = nc.reduce((s, b) => s + b.size, 0);
  tendered += ncTotal;
  const ncRoom = Math.min(remaining, (input.nonCompetitiveShareMax ?? 1) * input.offering);
  const ncScale = ncTotal > ncRoom ? ncRoom / ncTotal : 1;
  for (const b of nc) {
    const amount = Math.min(b.size * ncScale, capLeft(b.bidder));
    give(b.bidder, "nonCompetitive", amount);
    remaining -= amount;
  }

  const bids = input.competitive.filter((b) => b.size > 0).slice().sort((a, b) => a.yield - b.yield);
  tendered += bids.reduce((s, b) => s + b.size, 0);

  let stopOut = Number.NaN;
  let allottedAtHigh = 1;
  let i = 0;
  while (i < bids.length && remaining > 1e-6) {
    const level = bids[i]!.yield;
    const atLevel: CompetitiveBid[] = [];
    while (i < bids.length && Math.abs(bids[i]!.yield - level) < LEVEL_EPS) atLevel.push(bids[i++]!);

    // Effective demand at this level, after each bidder's remaining cap.
    const eff = new Map<string, { cls: BidderClass; size: number }>();
    for (const b of atLevel) {
      const prev = eff.get(b.bidder)?.size ?? 0;
      eff.set(b.bidder, { cls: b.bidderClass, size: Math.min(prev + b.size, capLeft(b.bidder)) });
    }
    const demand = [...eff.values()].reduce((s, e) => s + e.size, 0);
    if (demand <= 0) continue;

    const fraction = demand <= remaining ? 1 : remaining / demand;
    for (const [bidder, e] of eff) give(bidder, e.cls, e.size * fraction);
    remaining -= demand * fraction;
    stopOut = level;
    allottedAtHigh = fraction;
  }

  const accepted = input.offering - Math.max(0, remaining);
  const shares = { dealer: 0, direct: 0, indirect: 0, nonCompetitive: 0 };
  if (accepted > 0) for (const k of Object.keys(shares) as (keyof typeof shares)[]) shares[k] = byClass[k] / accepted;

  return {
    stopOut,
    tailBp: Number.isNaN(stopOut) ? Number.NaN : (stopOut - input.whenIssued) / BP,
    bidToCover: accepted > 0 ? tendered / accepted : 0,
    allottedAtHigh,
    accepted,
    unsold: Math.max(0, remaining),
    awards,
    shares,
  };
}
