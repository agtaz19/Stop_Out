import { describe, expect, it } from "vitest";
import {
  benchmarkReturn,
  bondRoundReturn,
  checkAllocation,
  MARGIN_VIOLATION,
  type Curve,
  type EpisodeFile,
  type FundState,
  type MarketDay,
  type MarketWindow,
  NO_POSITIONS,
  pensionLiabilityReturn,
  resolveFundRound,
  type SleeveState,
  type SleeveWeights,
  windowFromEpisode,
} from "../src/index.ts";

const flat = (y: number): Curve => ({ "3m": y, "2y": y, "5y": y, "10y": y, "30y": y });
const bump = (c: Curve, tenor: keyof Curve, bp: number): Curve => ({ ...c, [tenor]: c[tenor] + bp * 1e-4 });
const W = (w: Partial<SleeveWeights>): SleeveWeights => ({ ...NO_POSITIONS, ...w });

function makeWindow(days: Array<Partial<MarketDay> & { date: string; curve: Curve }>, dtYears = 0.25): MarketWindow {
  return {
    id: "test",
    dtYears,
    equityDividends: 0,
    days: days.map((d) => ({ equity: 100, vix: 20, ...d })),
  };
}

const sleeve = (memberId: string, capital: number, weights: SleeveWeights = NO_POSITIONS): SleeveState => ({
  memberId, capital, weights, index: 1, peak: 1, activeIndex: 1, activePeak: 1, halfCapital: false,
});

const fund = (role: FundState["role"], capital: number, tier: FundState["tier"] = "mid"): FundState => ({
  fundId: "F", role, tier, originalCapital: capital, index: 1, peak: 1,
});

// A 30y selloff: +60bp at the worst point, +20bp by the end, VIX peaking at 35.
const c0 = flat(0.04);
const selloff = makeWindow([
  { date: "2023-01-02", curve: c0, vix: 20 },
  { date: "2023-02-15", curve: bump(c0, "30y", 60), vix: 35 },
  { date: "2023-04-03", curve: bump(c0, "30y", 20), vix: 30 },
]);

describe("resolveFundRound: basics", () => {
  it("returns the bill rate for an all-cash macro fund, with zero excess", () => {
    const w = makeWindow([{ date: "2023-01-02", curve: c0 }, { date: "2023-04-03", curve: c0 }]);
    const r = resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: NO_POSITIONS }], window: w });
    expect(r.fundReturn).toBeCloseTo(0.04 * 0.25, 12);
    expect(r.normalizedExcess).toBeCloseTo(0, 12);
    expect(r.margin.met).toBe(true);
    expect(r.penaltyPoints).toBe(0);
  });

  it("charges trading costs on the change from drifted weights", () => {
    const w = makeWindow([{ date: "2023-01-02", curve: c0 }, { date: "2023-04-03", curve: c0 }]);
    const r = resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ w10: 1 }) }], window: w });
    // $100M of 10s at VIX 20: 1.5bp + 10 x sqrt(0.05) bp.
    expect(r.members[0]!.tradingCostUsd).toBeCloseTo(1e8 * (1.5 + 10 * Math.sqrt(0.05)) * 1e-4, 2);
  });

  it("drifts weights with each position's own return", () => {
    const end = bump(c0, "10y", 50);
    const w = makeWindow([{ date: "2023-01-02", curve: c0 }, { date: "2023-04-03", curve: end }]);
    const r = resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ w10: 0.5 }) }], window: w });
    const r10 = bondRoundReturn("10y", c0, end, 0.25);
    const m = r.members[0]!;
    expect(m.next.weights.w10).toBeCloseTo((0.5 * (1 + r10)) / (1 + m.return), 12);
  });

  it("refuses equity futures in a window with no equity data", () => {
    const w = makeWindow([{ date: "2023-01-02", curve: c0, equity: null }, { date: "2023-04-03", curve: c0, equity: null }]);
    expect(() =>
      resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ equityFutures: 0.5 }) }], window: w }),
    ).toThrow(/equity/);
  });
});

describe("resolveFundRound: margin (collateral pool)", () => {
  const rally30 = makeWindow([
    { date: "2023-01-02", curve: c0, vix: 20 },
    { date: "2023-02-15", curve: bump(c0, "30y", -60), vix: 35 },
    { date: "2023-04-03", curve: bump(c0, "30y", -20), vix: 30 },
  ]);

  it("never calls bonds owned outright", () => {
    const r = resolveFundRound({ fund: fund("pension", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ w30: 1 }) }], window: selloff });
    expect(r.margin.buffer).toBeCloseTo(0, 6);
    expect(r.margin.variationMargin).toBe(0);
    expect(r.margin.met).toBe(true);
  });

  it("calls a levered pension with no cash or 2y notes, sells 30s, and charges 35 points", () => {
    const r = resolveFundRound({ fund: fund("pension", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ w30: 1.5 }) }], window: selloff });
    // $50M of 30s financed in repo at a 4% haircut, with nothing to post it from.
    expect(r.margin.buffer).toBeCloseTo(-0.04 * 50e6, 0);
    expect(r.margin.worstDate).toBe("2023-02-15");
    expect(r.margin.met).toBe(false);
    expect(r.margin.penaltyPoints).toBeCloseTo(35, 10);
    expect(r.margin.forcedFractions.w30).toBeGreaterThan(0);
    expect(r.members[0]!.forcedSaleCostUsd).toBeGreaterThan(0);
    expect(r.blowUp).toBeNull();
  });

  it("meets the same selloff from a 2y buffer", () => {
    const r = resolveFundRound({ fund: fund("pension", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ w2: 0.1, w30: 1.4 }) }], window: selloff });
    // 2y at 99% of value, less a 4% haircut on the $50M of 30s financed.
    expect(r.margin.buffer).toBeCloseTo(0.99 * 10e6 - 0.04 * 50e6, 0);
    // Only the financed 30s are called: 50/140 of the 30y loss, plus haircuts rising with VIX.
    expect(r.margin.variationMargin).toBeGreaterThan(4e6);
    expect(r.margin.met).toBe(true);
    expect(r.penaltyPoints).toBe(0);
  });

  it("calls short positions on a rally", () => {
    const r = resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ w30: -1.6 }) }], window: rally30 });
    expect(r.margin.buffer).toBeCloseTo(100e6 - 0.04 * 160e6, 0);
    expect(r.margin.variationMargin).toBeGreaterThan(0.006 * 15 * 160e6);
    expect(r.margin.met).toBe(true);
  });

  it("pools margin across a team: one member's spare cash covers another's call", () => {
    const levered = { sleeve: sleeve("levered", 50e6), target: W({ w30: 1.5 }) };
    const solo = resolveFundRound({ fund: fund("pension", 50e6), members: [levered], window: selloff });
    expect(solo.margin.met).toBe(false);
    const team = resolveFundRound({
      fund: fund("pension", 100e6),
      members: [levered, { sleeve: sleeve("cash-heavy", 50e6), target: NO_POSITIONS }],
      window: selloff,
    });
    expect(team.margin.buffer).toBeGreaterThan(20e6);
    expect(team.margin.met).toBe(true);
  });
});

describe("resolveFundRound: drawdown stop, blow-up, relaunch", () => {
  const rally = (bp: number, tenor: keyof Curve) =>
    makeWindow([{ date: "2023-01-02", curve: c0 }, { date: "2023-04-03", curve: bump(c0, tenor, bp) }]);

  it("stops a member whose active return falls 4 tau below its peak and halves its capital next round", () => {
    // Macro: tau 6%, so the stop is at 24% below the benchmark (cash).
    const r = resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ w10: 2.5 }) }], window: rally(150, "10y") });
    const m = r.members[0]!;
    expect(m.return - r.benchmarkReturn).toBeLessThan(-0.24);
    expect(m.drawdownStop).toBe(true);
    expect(m.next.activeIndex).toBeCloseTo(1 + m.return - r.benchmarkReturn, 12);
    expect(r.drawdownStops).toBe(1);
    expect(r.penaltyPoints).toBeGreaterThanOrEqual(20);
    expect(r.blowUp).toBeNull();

    const next = resolveFundRound({ fund: r.next, members: [{ sleeve: m.next, target: W({ w10: 2.5 }) }], window: rally(0, "10y") });
    expect(next.members[0]!.appliedWeights.w10).toBeCloseTo(1.25, 12);
  });

  it("does not stop a member whose active loss stays under 4 tau", () => {
    const r = resolveFundRound({ fund: fund("macro", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ w10: 1.5 }) }], window: rally(100, "10y") });
    expect(r.members[0]!.return).toBeLessThan(-0.1);
    expect(r.members[0]!.drawdownStop).toBe(false);
  });

  it("does not stop a pension that holds its benchmark through a selloff", () => {
    const r = resolveFundRound({ fund: fund("pension", 100e6), members: [{ sleeve: sleeve("a", 100e6), target: W({ w30: 1 }) }], window: rally(100, "30y") });
    expect(r.members[0]!.return).toBeLessThan(-0.1);
    expect(r.members[0]!.drawdownStop).toBe(false);
  });

  it("blows up a fund 35% below peak, relaunches it at 25%, and re-tiers it", () => {
    const r = resolveFundRound({
      fund: fund("macro", 100e6, "mid"),
      members: [
        { sleeve: sleeve("a", 50e6), target: W({ w30: 3 }) },
        { sleeve: sleeve("b", 50e6), target: W({ w30: 3 }) },
      ],
      window: rally(100, "30y"),
    });
    expect(r.fundReturn).toBeLessThan(-0.35);
    expect(r.blowUp).toEqual({ capital: 25e6, tier: "small" });
    expect(r.next).toMatchObject({ tier: "small", originalCapital: 25e6, index: 1, peak: 1 });
    expect(r.members.map((m) => m.next.capital)).toEqual([12.5e6, 12.5e6]);
    expect(r.members[0]!.next.weights).toEqual(NO_POSITIONS);
    expect(r.penaltyPoints).toBeGreaterThanOrEqual(100);
  });
});

describe("benchmarks and mandates", () => {
  const end = bump(bump(c0, "30y", 34), "10y", 20);
  const w = makeWindow([{ date: "2023-01-02", curve: c0, equity: 100 }, { date: "2023-04-03", curve: end, equity: 103 }]);

  it("measures each role against its own benchmark", () => {
    expect(benchmarkReturn("macro", w)).toBeCloseTo(0.04 * 0.25, 12);
    expect(benchmarkReturn("pension", w)).toBeCloseTo(pensionLiabilityReturn(0.04, 0.0034, 0.25), 12);
    expect(benchmarkReturn("bank", w)).toBeCloseTo(0.7 * bondRoundReturn("2y", c0, end, 0.25) + 0.3 * bondRoundReturn("10y", c0, end, 0.25), 12);
    expect(benchmarkReturn("balanced", w)).toBeCloseTo(0.6 * 0.03 + 0.4 * bondRoundReturn("10y", c0, end, 0.25), 12);
  });

  it("accepts a plain 60/40 and rejects allocations outside each mandate", () => {
    expect(checkAllocation("balanced", W({ equityFutures: 0.6, w10: 0.4 }), 100e6, c0).ok).toBe(true);
    expect(checkAllocation("balanced", W({ equityFutures: 0.9, w10: 0.4 }), 100e6, c0).ok).toBe(false);
    expect(checkAllocation("pension", W({ w30: 1, steepener: 0.1 }), 100e6, c0).violations).toContain("the steepener is not allowed for this role");
    expect(checkAllocation("bank", W({ w10: 1.2 }), 100e6, c0).ok).toBe(false);
    const dv01 = checkAllocation("macro", W({ w10: 5 }), 100e6, c0);
    expect(dv01.ok).toBe(false);
    expect(dv01.violations.some((v) => v.startsWith("DV01"))).toBe(true);
    // A full bond book leaves no cash for futures margin.
    const im = checkAllocation("macro", W({ w30: 1, equityFutures: 2 }), 100e6, c0);
    expect(im.violations).toContain(MARGIN_VIOLATION);
    expect(im.initialMargin).toBeCloseTo(16e6, 0);
    // Leverage needs a buffer, and the check reports how far yields can rise before a call.
    expect(checkAllocation("pension", W({ w30: 1.5 }), 100e6, c0).violations).toContain(MARGIN_VIOLATION);
    const buffered = checkAllocation("pension", W({ w2: 0.1, w30: 1.4 }), 100e6, c0);
    expect(buffered.ok).toBe(true);
    expect(buffered.bufferBp).toBeGreaterThan(60);
    expect(buffered.bufferBp).toBeLessThan(150);
    expect(checkAllocation("pension", W({ w30: 1 }), 100e6, c0).bufferBp).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("windowFromEpisode", () => {
  const ep: EpisodeFile = {
    id: "ep",
    window: { start: "2023-03-08", end: "2023-03-10", dt_years: 2 / 365 },
    series: {
      DGS3MO: { daily: [["2023-03-08", 5.0], ["2023-03-09", 5.1], ["2023-03-10", 5.0]] },
      DGS2: { daily: [["2023-03-08", 5.05], ["2023-03-10", 4.6]] },
      DGS5: { daily: [["2023-03-08", 4.3], ["2023-03-09", 4.2], ["2023-03-10", 4.0]] },
      DGS10: { daily: [["2023-03-08", 3.98], ["2023-03-09", 3.9], ["2023-03-10", 3.7]] },
      DGS30: { daily: [["2023-03-08", 3.88], ["2023-03-09", 3.85], ["2023-03-10", 3.7]] },
      VIXCLS: { daily: [["2023-03-08", 19], ["2023-03-09", 22], ["2023-03-10", 25]] },
      SP500: { daily: [["2023-03-08", 4000], ["2023-03-09", 3920], ["2023-03-10", 3860]] },
    },
  };

  it("shifts every yield by the hidden offset, indexes the S&P to 100, and fills gaps", () => {
    const w = windowFromEpisode(ep, 100);
    expect(w.days).toHaveLength(3);
    expect(w.days[0]!.curve["10y"]).toBeCloseTo(0.0498, 12);
    expect(w.days[1]!.curve["2y"]).toBeCloseTo(0.0605, 12); // forward-filled from 3/8, plus 100bp
    expect(w.days[0]!.equity).toBe(100);
    expect(w.days[2]!.equity).toBeCloseTo(96.5, 12);
  });

  it("leaves equity null when the episode has no S&P series", () => {
    const { SP500: _drop, ...rest } = ep.series;
    const w = windowFromEpisode({ ...ep, series: rest }, -60);
    expect(w.days.every((d) => d.equity === null)).toBe(true);
  });
});
