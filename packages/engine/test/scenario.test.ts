import { describe, expect, it } from "vitest";
import {
  type AgentMarketState,
  checkSessionSize,
  clearAuction,
  clearRoundAuction,
  createRng,
  DEFAULT_SESSION_PARAMS,
  emptySession,
  EventLog,
  type MarketRow,
  type NewEvent,
  planWindowLoader,
  plannedRoundOpening,
  realismWarnings,
  reduce,
  replay,
  resolveLockedRound,
  resolvePlan,
  runRoundAuction,
  type SessionEvent,
  type SessionPlan,
  type SessionState,
  type SyntheticSpec,
  standardPlan,
  syntheticWindow,
  validatePlan,
  validateSyntheticSpec,
  windowFromTable,
  NO_POSITIONS,
} from "../src/index.ts";

const spec = (over: Partial<SyntheticSpec> = {}): SyntheticSpec => ({
  seed: "fic-1",
  tradingDays: 40,
  startCurvePct: { "3m": 5.2, "2y": 4.8, "5y": 4.5, "10y": 4.4, "30y": 4.6 },
  endShiftBp: { "3m": 0, "2y": -60, "5y": -45, "10y": -30, "30y": -20 },
  dailyNoiseBp: 4,
  vix: { start: 18, peak: 42, end: 26, peakAt: 0.4 },
  equity: { endReturnPct: -8, waypoints: [{ at: 0.4, returnPct: -15 }], dailyVolPct: 1.2 },
  ...over,
});

describe("fictional markets", () => {
  it("hit the facilitator's start and end values exactly and replay identically", () => {
    const w = syntheticWindow("f", spec());
    expect(syntheticWindow("f", spec())).toEqual(w);
    const first = w.days[0]!;
    const last = w.days[w.days.length - 1]!;
    expect(w.days).toHaveLength(41);
    expect(first.curve["10y"]).toBeCloseTo(0.044, 12);
    expect(last.curve["2y"]).toBeCloseTo(0.048 - 0.006, 12);
    expect(first.vix).toBeCloseTo(18, 12);
    expect(last.vix).toBeCloseTo(26, 12);
    expect(last.equity!).toBeCloseTo(92, 9);
    expect(Math.max(...w.days.map((d) => d.vix))).toBeGreaterThan(35);
    expect(w.dtYears).toBeCloseTo(56 / 365, 12); // 40 trading days after the start, weekends skipped
    expect(first.date.startsWith("2101")).toBe(true);
  });

  it("pass through waypoints exactly when there is no noise", () => {
    const w = syntheticWindow("f", spec({ dailyNoiseBp: 0, waypoints: [{ at: 0.5, shiftBp: 50 }], endShiftBp: 0 }));
    expect(w.days[20]!.curve["10y"]).toBeCloseTo(0.044 + 0.005, 12);
    expect(w.days[40]!.curve["10y"]).toBeCloseTo(0.044, 12);
  });

  it("reject unusable specs and warn on unrealistic paths", () => {
    expect(validateSyntheticSpec(spec({ tradingDays: 5 }))).toHaveLength(1);
    expect(validateSyntheticSpec(spec({ vix: { start: 30, peak: 20, end: 25, peakAt: 0.5 } }))[0]).toMatch(/peak/);
    expect(realismWarnings(syntheticWindow("f", spec()))).toEqual([]);
    const jump = syntheticWindow("j", spec({ dailyNoiseBp: 0, tradingDays: 20, waypoints: [{ at: 0.05, shiftBp: 80 }], endShiftBp: 80 }));
    expect(realismWarnings(jump).some((x) => x.startsWith("10y moved more than 40bp"))).toBe(true);
  });

  it("build from an uploaded table, indexing equity to 100", () => {
    const row = (date: string, ten: number, spx: number): MarketRow => ({
      date, curvePct: { "3m": 5, "2y": 4.5, "5y": 4.3, "10y": ten, "30y": 4.4 }, vix: 20, equity: spx,
    });
    const w = windowFromTable("t", [row("2030-01-02", 4.2, 5000), row("2030-02-01", 4.3, 5100), row("2030-04-01", 4.0, 4750)]);
    expect(w.days[2]!.equity).toBeCloseTo(95, 12);
    expect(w.days[1]!.curve["10y"]).toBeCloseTo(0.043, 12);
    expect(() => windowFromTable("t", [row("2030-02-01", 4, 1), row("2030-01-01", 4, 1)])).toThrow(/increasing/);
  });
});

describe("session plans", () => {
  const ctx = {
    episodeIds: ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9"],
    reservedWindows: [{ id: "practice-2018q4", start: "2018-10-01", end: "2018-12-31" }],
  };

  it("allow 5 to 1,000 players", () => {
    expect(checkSessionSize(4)).toHaveLength(1);
    expect(checkSessionSize(1000)).toEqual([]);
    expect(checkSessionSize(1001)).toHaveLength(1);
  });

  it("layer user overrides on a preset on the defaults", () => {
    const r = resolvePlan({ name: "x", preset: "stress", overrides: { costs: { etaBp: 20 } }, rounds: [] });
    expect(r.params.costs.etaBp).toBe(20); // user wins
    expect(r.params.costs.forcedSaleMultiple).toBe(4); // preset kept
    expect(r.params.costs.repoSpreadBp.small).toBe(75); // default kept
    expect(DEFAULT_SESSION_PARAMS.costs.etaBp).toBe(10); // defaults untouched
  });

  it("build a standard plan from curated episodes with the default auction rounds", () => {
    const big = standardPlan("club night", ctx.episodeIds, 600, "s");
    expect(big.rounds).toHaveLength(8);
    expect(big.rounds.flatMap((r, i) => (r.auction ? [i + 1] : []))).toEqual([2, 4, 7]);
    expect(standardPlan("club night", ctx.episodeIds, 600, "s")).toEqual(big);
    const small = standardPlan("x", ctx.episodeIds, 10, "s");
    expect(small.rounds).toHaveLength(6);
    expect(small.rounds.flatMap((r, i) => (r.auction ? [i + 1] : []))).toEqual([2, 4]);
    expect(validatePlan(big, ctx).errors).toEqual([]);
  });

  it("block out-of-range parameters, bad mixes, missing episodes, and practice-window overlaps", () => {
    const plan: SessionPlan = {
      name: "bad",
      preset: "standard",
      overrides: { costs: { etaBp: 100 }, tierMix: { small: 0.5, mid: 0.5, large: 0.5 } },
      rounds: [
        { source: { kind: "preset", episodeId: "missing" } },
        { source: { kind: "historical", start: "2018-11-01", end: "2019-01-31" } },
        { source: { kind: "fictional", spec: spec({ tradingDays: 500 }) } },
      ],
    };
    const { errors, warnings } = validatePlan(plan, ctx);
    expect(errors.some((e) => e.startsWith("costs.etaBp"))).toBe(true);
    expect(errors.some((e) => e.startsWith("tier mix"))).toBe(true);
    expect(errors.some((e) => e.includes("missing is not built"))).toBe(true);
    expect(errors.some((e) => e.includes("practice-2018q4"))).toBe(true);
    expect(errors.some((e) => e.startsWith("round 3: trading days"))).toBe(true);
    expect(warnings).toContain("custom parameters: game balance is calibrated only for the presets");
    expect(warnings).toContain("round 2: no briefing written; players see the analyst panel only");
  });
});

describe("scale and auction difficulty", () => {
  it("caps non-competitive bids together at their share of the offering", () => {
    const nonCompetitive = Array.from({ length: 100 }, (_, i) => ({ bidder: `s${i}`, size: 10e6 }));
    const r = clearAuction({
      offering: 500e6, whenIssued: 0.04, nonCompetitive, nonCompetitiveShareMax: 0.3,
      competitive: [{ bidder: "d", bidderClass: "dealer", yield: 0.0401, size: 2e9 }], awardCap: 1,
    });
    expect(r.shares.nonCompetitive).toBeCloseTo(0.3, 12);
    expect(r.awards["s0"]).toBeCloseTo(1.5e6, 6);
    expect(r.stopOut).toBe(0.0401);
  });

  it("clears at a higher yield when agent demand is thinner", () => {
    const state: AgentMarketState = { tenYearChangeBp: 0, tenYearVsAverageBp: 0, slope2s10sBp: 0, vix: 20, dollarChangePct: 0, tags: [] };
    const run = (scale: number) =>
      runRoundAuction(
        { offering: 1e9, whenIssued: 0.04, playerBids: [], agentState: state, rng: createRng("same") },
        { ...resolvePlan({ name: "x", preset: "standard", rounds: [] }).params.auction, agentDemandScale: scale },
      ).result.stopOut;
    expect(run(0.6)).toBeGreaterThan(run(1.4));
  });
});

describe("a planned session", () => {
  const plan = resolvePlan({
    name: "fictional night",
    preset: "standard",
    rounds: [
      { source: { kind: "fictional", spec: spec() }, costs: { etaBp: 30 }, briefing: "Desk note." },
      { source: { kind: "fictional", spec: spec({ seed: "fic-2", endShiftBp: 25 }) }, auction: { agentDemandScale: 0.9 }, briefing: "Desk note." },
      { source: { kind: "fictional", spec: spec({ seed: "fic-3", endShiftBp: -10 }) }, briefing: "Desk note." },
    ],
  });
  const windowFor = planWindowLoader(plan, () => {
    throw new Error("no real data in a fictional plan");
  });
  const calm: AgentMarketState = { tenYearChangeBp: 0, tenYearVsAverageBp: 0, slope2s10sBp: 0, vix: 18, dollarChangePct: 0, tags: [] };

  function play(p = plan) {
    let t = 0;
    const log = new EventLog(() => (t += 1000));
    let state: SessionState = emptySession();
    const push = (e: NewEvent): SessionEvent => {
      const full = log.append(e);
      state = reduce(state, full);
      return full;
    };
    push({ type: "session.created", seed: "plan-1", rounds: p.rounds.length, format: "remote", plan: p });
    push({ type: "fund.registered", fundId: "M", role: "macro", tier: "mid", capital: 100e6, memberIds: ["m1"], visible: true });
    for (let r = 1; r <= p.rounds.length; r += 1) {
      push(plannedRoundOpening(p, r, { offsetBp: 120, humanCapital: 100e6, agentState: calm }));
      // The auction clears against the same planned window the round resolves on.
      if (state.open?.auction) push(clearRoundAuction(state, windowFor(state.open.episodeId, state.open.offsetBp)));
      push({ type: "allocation.submitted", round: r, fundId: "M", memberId: "m1", weights: { ...NO_POSITIONS, w10: r % 2 ? 1.5 : -1 } });
      push({ type: "round.locked", round: r });
      push(resolveLockedRound(state, windowFor(state.open!.episodeId, state.open!.offsetBp)));
    }
    return { log, state };
  }

  it("opens rounds from the plan, unblinded for fictional data, and replays exactly", () => {
    const opening = plannedRoundOpening(plan, 2, { offsetBp: 120, humanCapital: 100e6, agentState: calm });
    expect(opening).toMatchObject({ episodeId: "fictional:round-2", offsetBp: 0, finalRound: false, auction: { offering: 500e6 } });
    expect(plannedRoundOpening(plan, 3, { offsetBp: 120, humanCapital: 100e6, agentState: calm }).finalRound).toBe(true);

    const { log, state } = play();
    expect(state.history).toHaveLength(3);
    expect(replay(log.all(), windowFor).mismatches).toEqual([]);
  });

  it("charges the round's own trading costs", () => {
    const cheap = resolvePlan({ name: "cheap", preset: "standard", rounds: plan.rounds.map((r) => ({ ...r, costs: {} })) });
    const costly = play().state.history[0]![0]!.normalizedExcess;
    const free = play(cheap).state.history[0]![0]!.normalizedExcess;
    expect(costly).toBeLessThan(free);
  });
});
