import { describe, expect, it } from "vitest";
import {
  type AgentMarketState,
  applyTailImpact,
  awardedSleeve,
  awardEntryGainUsd,
  type BidContext,
  classForTier,
  clearRoundAuction,
  createRng,
  type Curve,
  dealerObligation,
  emptySession,
  EventLog,
  type FundState,
  type MarketDay,
  type MarketWindow,
  maxFeasibleAward,
  NO_POSITIONS,
  type NewEvent,
  offeringSize,
  proRataAssignment,
  reduce,
  replay,
  resolveFundRound,
  resolveLockedRound,
  runRoundAuction,
  type SessionEvent,
  type SessionState,
  type SleeveState,
  type SleeveWeights,
  validateAssignment,
  validateAuctionBid,
} from "../src/index.ts";

const flat = (y: number): Curve => ({ "3m": y, "2y": y, "5y": y, "10y": y, "30y": y });
const W = (w: Partial<SleeveWeights>): SleeveWeights => ({ ...NO_POSITIONS, ...w });
const bp = (x: number) => x * 1e-4;
const c0 = flat(0.04);
const WI = 0.04;

function makeWindow(days: Array<Partial<MarketDay> & { date: string; curve: Curve }>, dtYears = 0.25): MarketWindow {
  return { id: "test", dtYears, equityDividends: 0, days: days.map((d) => ({ equity: 100, vix: 20, ...d })) };
}
const quiet = makeWindow([
  { date: "2023-01-02", curve: c0 },
  { date: "2023-02-15", curve: c0 },
  { date: "2023-04-03", curve: c0 },
]);

const sleeve = (memberId: string, capital: number, weights: SleeveWeights = NO_POSITIONS): SleeveState => ({
  memberId, capital, weights, index: 1, peak: 1, activeIndex: 1, activePeak: 1, halfCapital: false,
});
const fund = (role: FundState["role"], capital: number, tier: FundState["tier"] = "mid"): FundState => ({
  fundId: "F", role, tier, originalCapital: capital, index: 1, peak: 1,
});
const calm: AgentMarketState = { tenYearChangeBp: 0, tenYearVsAverageBp: 0, slope2s10sBp: 0, vix: 20, dollarChangePct: 0, tags: [] };

describe("auction bid rules", () => {
  const ctx = (over: Partial<BidContext> = {}): BidContext => ({
    role: "macro", tier: "mid", capital: 100e6, holdings: NO_POSITIONS, curve: c0, whenIssued: WI, offering: 500e6, largeFunds: 0, ...over,
  });

  it("maps tiers to bidder classes and sizes the offering", () => {
    expect([classForTier("small"), classForTier("mid"), classForTier("large")]).toEqual(["indirect", "direct", "dealer"]);
    expect(offeringSize(1e9)).toBe(500e6);
    expect(offeringSize(5e9)).toBe(1e9);
  });

  it("enforces the non-competitive limit and keeps large funds competitive", () => {
    expect(validateAuctionBid({ fundId: "A", mode: "noncompetitive", size: 10e6 }, ctx({ tier: "small" })).ok).toBe(true);
    expect(validateAuctionBid({ fundId: "A", mode: "noncompetitive", size: 12e6 }, ctx({ tier: "small" })).ok).toBe(false);
    expect(validateAuctionBid({ fundId: "A", mode: "noncompetitive", size: 5e6 }, ctx({ tier: "large", capital: 500e6 })).violations).toContain(
      "large funds must bid competitively",
    );
  });

  it("allows at most three competitive bids, quoted to 0.1bp", () => {
    const four = [0, 1, 2, 3].map((i) => ({ yield: WI + bp(i), size: 1e6 }));
    expect(validateAuctionBid({ fundId: "A", mode: "competitive", bids: four }, ctx()).ok).toBe(false);
    expect(validateAuctionBid({ fundId: "A", mode: "competitive", bids: [{ yield: WI + bp(0.25), size: 1e6 }] }, ctx()).ok).toBe(false);
    expect(validateAuctionBid({ fundId: "A", mode: "competitive", bids: [{ yield: WI + bp(0.3), size: 1e6 }] }, ctx()).ok).toBe(true);
  });

  it("checks limits as if every bid were filled", () => {
    // Balanced: 10y capped at 60% and no repo. Holding 50% 10y and 50% equity leaves room for $10M.
    const holdings = W({ w10: 0.5, equityFutures: 0.5 });
    const c = ctx({ role: "balanced", holdings });
    expect(maxFeasibleAward(c, 50e6)).toBeCloseTo(10e6, -4);
    const bid = (size: number) => ({ fundId: "B", mode: "competitive" as const, bids: [{ yield: WI, size }] });
    expect(validateAuctionBid(bid(9e6), c).ok).toBe(true);
    const over = validateAuctionBid(bid(12e6), c);
    expect(over.ok).toBe(false);
    expect(over.violations.every((v) => v.startsWith("if fully filled"))).toBe(true);
  });

  it("holds large funds to their pro-rata share within 3bp of WI, reduced by their limits", () => {
    const c = ctx({ tier: "large", capital: 500e6, largeFunds: 1 });
    expect(dealerObligation(c)).toBeCloseTo(125e6, -3); // 500M / (1 large fund + 3 house dealers)
    const wide = { fundId: "L", mode: "competitive" as const, bids: [{ yield: WI + bp(4), size: 200e6 }] };
    expect(validateAuctionBid(wide, c).ok).toBe(false);
    const near = { fundId: "L", mode: "competitive" as const, bids: [{ yield: WI + bp(2), size: 130e6 }, { yield: WI + bp(5), size: 20e6 }] };
    expect(validateAuctionBid(near, c).ok).toBe(true);
    // A bank already full of bonds owes only what its limits allow.
    const bank = ctx({ tier: "large", role: "bank", capital: 500e6, largeFunds: 1, holdings: W({ w2: 0.95 }) });
    expect(dealerObligation(bank)).toBeLessThanOrEqual(0.05 * 500e6 + 1);
  });

  it("validates the desk head's assignment of awarded bonds", () => {
    const sleeves = { a: sleeve("a", 50e6), b: sleeve("b", 50e6) };
    expect(validateAssignment("balanced", 10e6, { a: 6e6, b: 4e6 }, sleeves, c0).ok).toBe(true);
    expect(validateAssignment("balanced", 10e6, { a: 6e6, b: 3e6 }, sleeves, c0).ok).toBe(false);
    expect(validateAssignment("balanced", 10e6, { a: 6e6, z: 4e6 }, sleeves, c0).ok).toBe(false);
    // Putting it all on one member breaks that member's 60% cap on the 10y.
    const tight = { a: sleeve("a", 10e6, W({ w10: 0.5, equityFutures: 0.5 })), b: sleeve("b", 50e6) };
    expect(validateAssignment("balanced", 10e6, { a: 10e6, b: 0 }, tight, c0).violations[0]).toMatch(/^a: /);
    expect(proRataAssignment(9e6, [sleeve("a", 20e6), sleeve("b", 10e6)])).toEqual({ a: 6e6, b: 3e6 });
  });
});

describe("round auction", () => {
  const run = (seed: string) =>
    runRoundAuction({
      offering: 500e6,
      whenIssued: WI,
      playerBids: [
        { tier: "mid", bid: { fundId: "M", mode: "competitive", bids: [{ yield: WI - bp(1), size: 30e6 }] } },
        { tier: "small", bid: { fundId: "S", mode: "noncompetitive", size: 8e6 } },
        { tier: "small", bid: { fundId: "T", mode: "competitive", bids: [{ yield: WI + bp(8), size: 5e6 }] } },
      ],
      agentState: calm,
      rng: createRng(seed),
    });

  it("is deterministic for a seed and fills aggressive and non-competitive bids in full", () => {
    const a = run("s1");
    expect(run("s1")).toEqual(a);
    expect(a.playerAwards["M"]).toBeCloseTo(30e6, 0);
    expect(a.playerAwards["S"]).toBeCloseTo(8e6, 0);
    expect(a.playerAwards["T"]).toBeUndefined(); // 8bp through the house dealers never fills
    expect(a.tailImpactBp).toBeCloseTo(0.5 * a.result.tailBp, 12);
    expect(a.result.accepted).toBeCloseTo(500e6, 0);
  });

  it("moves only the 10y, on every day of the window", () => {
    const moved = applyTailImpact(quiet, 1.5);
    for (const [i, d] of moved.days.entries()) {
      expect(d.curve["10y"] - quiet.days[i]!.curve["10y"]).toBeCloseTo(bp(1.5), 15);
      expect(d.curve["2y"]).toBe(quiet.days[i]!.curve["2y"]);
    }
    expect(applyTailImpact(quiet, 0)).toBe(quiet);
  });
});

describe("awarded bonds in a round", () => {
  it("land at the stop-out: a tail is an entry gain, and dollar positions are unchanged", () => {
    const award = { notional: 20e6, stopOut: WI + bp(2) };
    const gain = awardEntryGainUsd(award, WI + bp(1));
    expect(gain).toBeGreaterThan(0);
    expect(gain / 20e6).toBeCloseTo(bp(1) * 8.2, 3); // about one bp of a ~8.2-year duration
    expect(awardEntryGainUsd({ notional: 20e6, stopOut: WI }, WI)).toBeCloseTo(0, 6);

    const s = sleeve("m", 100e6, W({ w2: 0.3, equityFutures: 0.2 }));
    const { sleeve: after, gainUsd } = awardedSleeve(s, award, WI + bp(1));
    expect(after.capital).toBeCloseTo(100e6 + gainUsd, 6);
    expect(after.weights.w2 * after.capital).toBeCloseTo(30e6, 2);
    expect(after.weights.equityFutures * after.capital).toBeCloseTo(20e6, 2);
    expect(after.weights.w10 * after.capital).toBeCloseTo(20e6 + gainUsd, 2);
  });

  it("count in the member's and the fund's return, with no cost unless sold", () => {
    const stopOut = WI + bp(2); // the window's 10y is WI: a 2bp tail fully priced in
    const award = { notional: 20e6, stopOut };
    const s = sleeve("m", 100e6);
    const held = awardedSleeve(s, award, WI).sleeve.weights;

    const keep = resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: s, target: held, award }], window: quiet });
    const none = resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: s, target: NO_POSITIONS }], window: quiet });
    const sell = resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: s, target: NO_POSITIONS, award }], window: quiet });

    const m = keep.members[0]!;
    expect(m.tradingCostUsd).toBe(0);
    expect(m.awardGainUsd).toBeGreaterThan(0);
    expect(keep.capitalStart).toBe(100e6);
    expect(keep.fundReturn).toBeCloseTo(m.return, 15);
    // Flat market: 10y carry roughly matches cash, so keeping the award adds about the entry gain.
    expect(keep.fundReturn - none.fundReturn).toBeCloseTo(m.awardGainUsd / 100e6, 4);
    expect(m.next.index).toBeCloseTo(1 + m.return, 12);

    const sold = sell.members[0]!;
    expect(sold.tradingCostUsd).toBeGreaterThan(0);
    // Selling at the open banks the gain, which then earns cash carry with the rest: (1+g)(1+r_c) - 1 - cost/K.
    const g = sold.awardGainUsd / 100e6;
    expect(sell.fundReturn).toBeCloseTo((1 + g) * (1 + none.fundReturn) - 1 - sold.tradingCostUsd / 100e6, 12);
  });
});

describe("auction rounds in the session log", () => {
  const windows: Record<string, MarketWindow> = { ep1: quiet };
  const windowFor = (id: string) => windows[id]!;

  function playRound() {
    let t = 0;
    const log = new EventLog(() => (t += 1000));
    let state: SessionState = emptySession();
    const push = (e: NewEvent): SessionEvent => {
      const full = log.append(e);
      state = reduce(state, full);
      return full;
    };
    push({ type: "session.created", seed: "club-night-4", rounds: 1, format: "in_person" });
    push({ type: "fund.registered", fundId: "M", role: "macro", tier: "mid", capital: 100e6, memberIds: ["m1"], visible: true });
    push({ type: "fund.registered", fundId: "B", role: "balanced", tier: "small", capital: 20e6, memberIds: ["b1", "b2"], visible: true });
    push({ type: "fund.registered", fundId: "K", role: "bank", tier: "small", capital: 20e6, memberIds: ["k1"], visible: true });
    push({
      type: "round.opened", round: 1, episodeId: "ep1", offsetBp: 0, finalRound: true, runCertain: false,
      auction: { offering: 500e6, agentState: calm },
    });
    push({ type: "auction.bid.submitted", round: 1, bid: { fundId: "M", mode: "competitive", bids: [{ yield: WI - bp(1), size: 30e6 }] } });
    push({ type: "auction.bid.submitted", round: 1, bid: { fundId: "B", mode: "noncompetitive", size: 4e6 } });
    push({ type: "auction.bid.submitted", round: 1, bid: { fundId: "K", mode: "noncompetitive", size: 5e6 } });
    const cleared = push(clearRoundAuction(state, windowFor("ep1")));
    push({ type: "auction.bid.submitted", round: 1, bid: { fundId: "K", mode: "noncompetitive", size: 9e6 } }); // too late
    push({ type: "auction.assigned", round: 1, fundId: "B", byMember: { b1: 3e6, b2: 1e6 } });
    push({ type: "auction.assigned", round: 1, fundId: "K", byMember: { k1: 1e6 } }); // wrong total: ignored
    push({ type: "allocation.submitted", round: 1, fundId: "M", memberId: "m1", weights: W({ w10: 0.5 }) });
    push({ type: "round.locked", round: 1 });
    const resolved = push(resolveLockedRound(state, windowFor("ep1")));
    return { log, state, cleared, resolved };
  }

  it("logs bids, the clearing, and the assignment, and lands awards in sleeves", () => {
    const { cleared, resolved } = playRound();
    if (cleared.type !== "auction.cleared" || resolved.type !== "round.resolved") throw new Error("unexpected events");
    expect(cleared.playerAwards).toEqual({ M: expect.closeTo(30e6, 0), B: 4e6, K: 5e6 });
    expect(cleared.result.awards["fund:K"]).toBe(5e6); // the late bid was ignored

    // B held its award: b1 got $3M and b2 $1M, at market value.
    const b = resolved.results["B"]!.sleeves;
    expect(b["b1"]!.weights.w10 * b["b1"]!.capital).toBeGreaterThan(2.9e6);
    expect(b["b2"]!.weights.w10 * b["b2"]!.capital).toBeLessThan(1.1e6);
    // K's split was invalid, so its single member took the whole award.
    expect(resolved.results["K"]!.sleeves["k1"]!.weights.w10 * resolved.results["K"]!.sleeves["k1"]!.capital).toBeGreaterThan(4.9e6);
  });

  it("replays with no mismatches and catches a tampered clearing", () => {
    const { log } = playRound();
    expect(replay(log.all(), windowFor).mismatches).toEqual([]);

    const tampered = log.all().map((e) =>
      e.type === "auction.cleared" ? { ...e, stopOut: e.stopOut + bp(1), playerAwards: { ...e.playerAwards, M: 1e6 } } : e,
    );
    const fields = replay(tampered, windowFor).mismatches.map((m) => `${m.fundId}:${m.field}`);
    expect(fields).toContain("auction:stopOut");
    expect(fields).toContain("M:award");
  });
});
