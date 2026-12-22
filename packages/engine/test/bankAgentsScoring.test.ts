import { describe, expect, it } from "vitest";
import {
  ageHtmBook,
  assignHouseFunds,
  bondRoundReturn,
  bookHtmPurchases,
  checkAllocation,
  clearAuction,
  createRng,
  type Curve,
  executeDepositRun,
  generateAgentBids,
  type AgentMarketState,
  type FundState,
  houseFundCount,
  houseFundTarget,
  htmIncome,
  htmMarketValue,
  htmUnrealized,
  leaderboard,
  type MarketWindow,
  NO_POSITIONS,
  resolveBankRound,
  resolveFundRound,
  type Rng,
  type RoundEntry,
  scoreSession,
  type SleeveState,
} from "../src/index.ts";

const flat = (y: number): Curve => ({ "3m": y, "2y": y, "5y": y, "10y": y, "30y": y });
const c0 = flat(0.04);
const up100 = flat(0.05);
const win = (end: Curve): MarketWindow => ({
  id: "w",
  dtYears: 0.25,
  equityDividends: 0,
  days: [
    { date: "2023-01-02", curve: c0, equity: 100, vix: 20 },
    { date: "2023-04-03", curve: end, equity: 100, vix: 20 },
  ],
});
const fixedRng = (u: number): Rng => ({ next: () => u, uniform: (a, b) => a + (b - a) * u, normal: () => 0 });
const sleeve = (id: string, capital: number): SleeveState => ({ memberId: id, capital, weights: NO_POSITIONS, index: 1, peak: 1, activeIndex: 1, activePeak: 1, halfCapital: false });
const bankFund: FundState = { fundId: "B", role: "bank", tier: "mid", originalCapital: 100e6, index: 1, peak: 1 };

describe("HTM book", () => {
  it("carries par lots at cost, accrues coupon, and shows the hidden loss when yields rise", () => {
    const book = bookHtmPurchases([], { "10y": 80e6 }, c0);
    expect(htmMarketValue(book, c0)).toBeCloseTo(80e6, 0);
    expect(htmIncome(book, 0.25)).toBeCloseTo(80e6 * 0.04 * 0.25, 6);
    const aged = ageHtmBook(book, 0.25).book;
    expect(htmUnrealized(aged, up100)).toBeLessThan(-5e6);
  });

  it("repays lots at maturity", () => {
    let book = bookHtmPurchases([], { "2y": 10e6 }, c0);
    let matured = 0;
    for (let i = 0; i < 8; i += 1) {
      const r = ageHtmBook(book, 0.25);
      book = r.book;
      matured += r.matured;
    }
    expect(book).toHaveLength(0);
    expect(matured).toBe(10e6);
  });

  it("pays a run from cash, then AFS, then HTM, realizing the hidden loss pro rata", () => {
    const book = ageHtmBook(bookHtmPurchases([], { "10y": 85e6 }, c0), 0.25).book;
    const market = htmMarketValue(book, up100);
    const r = executeDepositRun({ capital: 100e6, cash: 5e6, afsValue: 10e6, book, curve: up100 });
    expect(r.withdrawn).toBe(20e6);
    expect(r.fromCash).toBe(5e6);
    expect(r.fromAfs).toBe(10e6);
    expect(r.fromHtm).toBeCloseTo(5e6, 0);
    expect(r.realizedHtm).toBeCloseTo((5e6 / market) * (market - 85e6), 0);
    expect(r.book[0]!.face).toBeCloseTo(85e6 * (1 - 5e6 / market), 0);
  });
});

describe("resolveBankRound", () => {
  const members = [{ sleeve: sleeve("a", 100e6), target: { ...NO_POSITIONS, w10: 0.8 } }];
  const base = { fund: bankFund, members, window: win(up100) };

  it("matches the ordinary round when purchases are tagged AFS and no run occurs", () => {
    const bank = resolveBankRound({ ...base, bank: { tag: "afs", book: [], runCertain: false, rng: fixedRng(0.99), finalRound: false } });
    const plain = resolveFundRound(base);
    expect(bank.fundReturn).toBeCloseTo(plain.fundReturn, 10);
    expect(bank.bank.run).toBeNull();
  });

  it("keeps a placeholder sleeve through a deposit run so the next round resolves", () => {
    // All capital goes into HTM, then a certain run in a selloff draws on the $1 AFS sleeves.
    const all = [{ sleeve: sleeve("a", 50e6), target: { ...NO_POSITIONS, w2: 0.7, w10: 0.3 } }, { sleeve: sleeve("b", 50e6), target: { ...NO_POSITIONS, w2: 0.7, w10: 0.3 } }];
    const r1 = resolveBankRound({ fund: bankFund, members: all, window: win(c0), bank: { tag: "htm", book: [], runCertain: false, rng: fixedRng(0.99), finalRound: false } });
    const s1 = r1.members.map((m) => ({ sleeve: m.next, target: m.next.weights }));
    const r2 = resolveBankRound({ fund: r1.next, members: s1, window: win(up100), bank: { tag: "afs", book: r1.bank.book, runCertain: true, rng: fixedRng(0), finalRound: false } });
    expect(r2.bank.run).not.toBeNull();
    for (const m of r2.members) expect(m.next.capital).toBeGreaterThanOrEqual(1);
    const s2 = r2.members.map((m) => ({ sleeve: m.next, target: m.next.weights }));
    expect(() => resolveBankRound({ fund: r2.next, members: s2, window: win(c0), bank: { tag: "afs", book: r2.bank.book, runCertain: false, rng: fixedRng(0.99), finalRound: false } })).not.toThrow();
  });

  it("hides a selloff in HTM: book return beats the benchmark while the loss stays unrealized", () => {
    const r = resolveBankRound({ ...base, bank: { tag: "htm", book: [], runCertain: false, rng: fixedRng(0.99), finalRound: false } });
    expect(r.bank.htmPurchases["10y"]).toBeCloseTo(80e6, 0);
    expect(r.fundReturn).toBeGreaterThan(0);
    expect(r.benchmarkReturn).toBeLessThan(0);
    expect(r.bank.unrealized).toBeLessThan(-5e6);
    expect(r.bank.runProbability).toBeGreaterThan(0.05);
  });

  it("makes the hidden loss real when depositors run", () => {
    const calm = resolveBankRound({ ...base, bank: { tag: "htm", book: [], runCertain: false, rng: fixedRng(0.99), finalRound: false } });
    const run = resolveBankRound({ ...base, members: [{ sleeve: sleeve("a", 100e6), target: { ...NO_POSITIONS, w10: 1 } }], bank: { tag: "htm", book: [], runCertain: true, rng: fixedRng(0.5), finalRound: false } });
    expect(run.bank.run).not.toBeNull();
    expect(run.bank.run!.realizedHtm).toBeLessThan(0);
    expect(run.fundReturn).toBeLessThan(calm.fundReturn);
    expect(run.capitalEnd).toBeLessThan(run.capitalStart * 0.85);
  });

  it("marks the whole book to market in the final round", () => {
    const r = resolveBankRound({ ...base, bank: { tag: "htm", book: [], runCertain: false, rng: fixedRng(0.99), finalRound: true } });
    expect(r.bank.finalMark).toBeCloseTo(r.bank.unrealized, 6);
    // Close to the marked-to-market outcome of holding 80% in 10s.
    expect(r.fundReturn).toBeCloseTo(0.8 * bondRoundReturn("10y", c0, up100, 0.25) + 0.2 * 0.04 * 0.25, 2);
  });
});

describe("auction agents", () => {
  const calm: AgentMarketState = { tenYearChangeBp: 0, tenYearVsAverageBp: 0, slope2s10sBp: 50, vix: 18, dollarChangePct: 0, tags: [] };
  const total = (state: AgentMarketState, type?: string, seeds = 300) => {
    let sum = 0;
    for (let s = 0; s < seeds; s += 1) {
      for (const b of generateAgentBids(1e9, 0.04, state, createRng(`seed-${s}`))) if (!type || b.bidder.includes(type)) sum += b.size;
    }
    return sum / seeds / 1e9;
  };

  it("bids with 27 agents, three of them house dealers at 35% each, WI +1 to +3bp", () => {
    const bids = generateAgentBids(1e9, 0.04, calm, createRng("x"));
    expect(bids).toHaveLength(27);
    const dealers = bids.filter((b) => b.bidderClass === "dealer");
    expect(dealers).toHaveLength(3);
    for (const d of dealers) {
      expect(d.size).toBeCloseTo(0.35e9, 0);
      expect((d.yield - 0.04) / 1e-4).toBeGreaterThanOrEqual(1);
      expect((d.yield - 0.04) / 1e-4).toBeLessThanOrEqual(3.0001);
    }
  });

  it("is replayable and covers about 1.95x the offering on average", () => {
    expect(generateAgentBids(1e9, 0.04, calm, createRng("r"))).toEqual(generateAgentBids(1e9, 0.04, calm, createRng("r")));
    expect(total(calm)).toBeCloseTo(1.95, 1);
  });

  it("applies scheduled and state biases", () => {
    expect(total({ ...calm, tags: ["tariff"] }, "foreignOfficial") / total(calm, "foreignOfficial")).toBeCloseTo(0.6, 1);
    expect(total({ ...calm, vix: 40 }, "hedgeFund") / total(calm, "hedgeFund")).toBeCloseTo(0.4, 1);
    expect(total({ ...calm, tenYearChangeBp: 45 }, "realMoney") / total(calm, "realMoney")).toBeCloseTo(1.3, 1);
  });

  it("clears an agents-only auction in full, with the dealers taking the rest", () => {
    const r = clearAuction({ offering: 1e9, whenIssued: 0.04, competitive: generateAgentBids(1e9, 0.04, calm, createRng("a")), nonCompetitive: [] });
    expect(r.unsold).toBeCloseTo(0, 0);
    expect(r.tailBp).toBeGreaterThanOrEqual(0);
    expect(r.shares.dealer).toBeGreaterThan(0.05);
  });
});

describe("house funds", () => {
  const ctx = { tenYearChangeBp: -30, slope2s10sBp: 40, curve: c0, capital: 100e6, rng: createRng("h") };

  it("keeps every strategy inside its role's mandate", () => {
    for (const role of ["macro", "bank", "pension", "balanced"] as const) {
      for (const strategy of ["benchmark", "trend", "carry"] as const) {
        const w = houseFundTarget({ ...ctx, role, strategy });
        expect(checkAllocation(role, w, 100e6, c0).ok).toBe(true);
      }
    }
  });

  it("extends duration after yields fall and goes to the front end when the curve inverts", () => {
    expect(houseFundTarget({ ...ctx, role: "bank", strategy: "trend" }).w10).toBeGreaterThan(0.3);
    expect(houseFundTarget({ ...ctx, role: "macro", strategy: "carry", slope2s10sBp: -40 }).w2).toBeGreaterThan(1);
  });

  it("adds house funds up to 8 below 41 players and 3 from 41 up", () => {
    expect(houseFundCount(5, 20)).toBe(3);
    expect(houseFundCount(10, 30)).toBe(0);
    expect(houseFundCount(20, 60)).toBe(3);
    expect(assignHouseFunds(4, ["macro", "balanced"], createRng("a")).map((h) => h.role)).toEqual(["macro", "balanced", "macro", "balanced"]);
  });
});

describe("session scoring", () => {
  const none = { blowUps: 0, marginShortfalls: 0, marginShortfallPoints: 0, drawdownStops: 0 };
  const e = (id: string, excess: number, is: number | null, visible = true, penalties = none): RoundEntry => ({
    id, visible, normalizedExcess: excess, forecastIntervalScore: is, penalties,
  });

  it("adds round, risk-adjusted, and forecast points and subtracts penalties", () => {
    const rounds = [
      [e("A", 1, 30), e("B", 0, 50), e("C", -1, null)],
      [e("A", 1, 30), e("B", 0, 130), e("C", -1, 10, true, { ...none, drawdownStops: 1 })],
    ];
    const s = Object.fromEntries(scoreSession(rounds).map((x) => [x.id, x]));
    expect(s.A!.roundPoints).toBeCloseTo(500, 9);
    expect(s.B!.roundPoints).toBeCloseTo(250, 9);
    expect(s.A!.riskAdjustedPoints).toBeCloseTo(300, 9);
    // Round 1: A beats B among forecasters (C submitted none). Round 2: C best, A middle, B worst.
    expect(s.A!.forecastPoints).toBeCloseTo(100 + 50, 9);
    expect(s.C!.forecastPoints).toBeCloseTo(100, 9);
    expect(s.C!.penaltyPoints).toBe(20);
    expect(s.C!.total).toBeCloseTo(s.C!.roundPoints + s.C!.riskAdjustedPoints + s.C!.forecastPoints - 20, 9);
  });

  it("lets hidden house funds shape the ranks while staying off the leaderboard", () => {
    const rounds = [[e("X", 1, 10), e("H", 2, 5, false), e("Y", 0, 20)]];
    const scores = scoreSession(rounds);
    const x = scores.find((s) => s.id === "X")!;
    expect(x.roundPoints).toBeCloseTo(250, 9); // second of three, not first of two
    const board = leaderboard(scores, {});
    expect(board.map((s) => s.id)).toEqual(["X", "Y"]);
  });

  it("keeps the 500-point round total in a six-round session", () => {
    const rounds = Array.from({ length: 6 }, () => [e("A", 1, 1), e("B", 0, 2)]);
    expect(scoreSession(rounds).find((s) => s.id === "A")!.roundPoints).toBeCloseTo(500, 9);
  });
});
