import { describe, expect, it } from "vitest";
import {
  type Curve,
  detectAccountIntegrity,
  detectAuctionClusters,
  detectCopyTiming,
  detectMirrorPairs,
  emptySession,
  EventLog,
  type MarketWindow,
  NO_POSITIONS,
  type NewEvent,
  reduce,
  replay,
  resolveLockedRound,
  riskVector,
  type RiskVector,
  scoresFromState,
  type SessionEvent,
  type SessionState,
} from "../src/index.ts";

const flat = (y: number): Curve => ({ "3m": y, "2y": y, "5y": y, "10y": y, "30y": y });
const c0 = flat(0.04);

describe("surveillance monitors", () => {
  const v = (fundId: string, round: number, x: [number, number, number, number], limitUse = 0.85): RiskVector => ({ fundId, round, x, limitUse });

  it("measures risk per $100M against role limits", () => {
    const r = riskVector("M", 1, "macro", [{ capital: 200e6, weights: { ...NO_POSITIONS, w10: 3 } }], c0);
    expect(r.x[1]).toBeGreaterThan(0.75);
    expect(r.limitUse).toBeCloseTo(Math.abs(r.x[1]), 12);
    const small = riskVector("S", 1, "macro", [{ capital: 10e6, weights: { ...NO_POSITIONS, w10: 3 } }], c0);
    expect(small.x[1]).toBeCloseTo(r.x[1], 12); // size-neutral
  });

  it("flags a mirror pair in 3 rounds, but not in 2, and not at low limit use", () => {
    const rounds = [1, 2, 3].map((r) => [v("A", r, [0, 0.8, 0, 0]), v("B", r, [0, -0.85, 0, 0]), v("C", r, [0.2, 0, 0, 0.1])]);
    const flags = detectMirrorPairs(rounds);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.subjects).toEqual(["A", "B"]);
    expect(detectMirrorPairs(rounds.slice(0, 2))).toHaveLength(0);
    const quiet = [1, 2, 3].map((r) => [v("A", r, [0, 0.3, 0, 0], 0.3), v("B", r, [0, -0.3, 0, 0], 0.3)]);
    expect(detectMirrorPairs(quiet)).toHaveLength(0);
  });

  it("flags three funds bidding together 2bp+ above when-issued", () => {
    const wi = 0.04;
    const bp = (x: number) => wi + x * 1e-4;
    expect(detectAuctionClusters(2, [{ fundId: "A", yield: bp(2.1) }, { fundId: "B", yield: bp(2.3) }, { fundId: "C", yield: bp(2.5) }], wi)).toHaveLength(1);
    expect(detectAuctionClusters(2, [{ fundId: "A", yield: bp(2.1) }, { fundId: "B", yield: bp(2.9) }, { fundId: "C", yield: bp(3.5) }], wi)).toHaveLength(0);
    expect(detectAuctionClusters(2, [{ fundId: "A", yield: bp(1) }, { fundId: "B", yield: bp(1.1) }, { fundId: "C", yield: bp(1.2) }], wi)).toHaveLength(0);
  });

  it("uses tighter copy-timing rules remotely", () => {
    const sub = (fundId: string, round: number, atMs: number) => ({ fundId, round, atMs, x: [0, 1, 0, 0.2] });
    const twoRounds = [1, 2].map((r) => [sub("A", r, 0), sub("B", r, 20_000)]);
    expect(detectCopyTiming(twoRounds, "in_person")).toHaveLength(0);
    expect(detectCopyTiming(twoRounds, "remote")).toHaveLength(1);
    const close = [1, 2, 3].map((r) => [sub("A", r, 0), sub("B", r, 10_000)]);
    expect(detectCopyTiming(close, "in_person")[0]!.action).toBe("warning");
  });

  it("blocks shared tokens and devices and flags a name on two funds", () => {
    const flags = detectAccountIntegrity([
      { playerId: "p1", token: "t1", deviceId: "d1", fundId: "A", rosterName: "Ana R." },
      { playerId: "p1", token: "t1", deviceId: "d2", fundId: "A", rosterName: "Ana R." },
      { playerId: "p2", token: "t2", deviceId: "d3", fundId: "B", rosterName: "Theo M." },
      { playerId: "p3", token: "t3", deviceId: "d3", fundId: "C", rosterName: "Theo M." },
    ]);
    expect(flags.map((f) => f.detail).sort()).toEqual([
      "one device tied to two players",
      "one player token active on two devices",
      "one roster name on two funds",
    ]);
  });
});

describe("event log and replay", () => {
  const windows: Record<string, MarketWindow> = {
    ep1: {
      id: "ep1", dtYears: 0.25, equityDividends: 0,
      days: [
        { date: "2023-01-02", curve: c0, equity: 100, vix: 18 },
        { date: "2023-02-15", curve: { ...c0, "10y": 0.0455, "30y": 0.047 }, equity: 96, vix: 30 },
        { date: "2023-04-03", curve: { ...c0, "10y": 0.044, "30y": 0.045 }, equity: 98, vix: 24 },
      ],
    },
    ep2: {
      id: "ep2", dtYears: 0.1, equityDividends: 0,
      days: [
        { date: "2023-05-01", curve: flat(0.044), equity: 98, vix: 22 },
        { date: "2023-06-06", curve: flat(0.041), equity: 103, vix: 16 },
      ],
    },
  };
  const windowFor = (id: string) => windows[id]!;

  function runSession(): { log: EventLog; state: SessionState } {
    let t = 0;
    const log = new EventLog(() => (t += 1000));
    let state = emptySession();
    const push = (e: NewEvent) => {
      state = reduce(state, log.append(e));
    };
    push({ type: "session.created", seed: "club-night-3", rounds: 2, format: "remote" });
    push({ type: "fund.registered", fundId: "M", role: "macro", tier: "mid", capital: 100e6, memberIds: ["m1"], visible: true });
    push({ type: "fund.registered", fundId: "B", role: "balanced", tier: "mid", capital: 100e6, memberIds: ["b1", "b2"], visible: true });
    push({ type: "fund.registered", fundId: "K", role: "bank", tier: "small", capital: 20e6, memberIds: ["k1"], visible: true });
    push({ type: "fund.registered", fundId: "H", role: "macro", tier: "mid", capital: 80e6, memberIds: ["h1"], visible: false });

    push({ type: "round.opened", round: 1, episodeId: "ep1", offsetBp: 0, finalRound: false, runCertain: false });
    push({ type: "allocation.submitted", round: 1, fundId: "M", memberId: "m1", weights: { ...NO_POSITIONS, w10: 1.2 } });
    push({ type: "allocation.submitted", round: 1, fundId: "B", memberId: "b1", weights: { ...NO_POSITIONS, equityFutures: 0.6, w10: 0.4 } });
    push({ type: "allocation.submitted", round: 1, fundId: "B", memberId: "b2", weights: { ...NO_POSITIONS, equityFutures: 0.5, w10: 0.5 } });
    push({ type: "bank.tagged", round: 1, fundId: "K", tag: "htm" });
    push({ type: "allocation.submitted", round: 1, fundId: "K", memberId: "k1", weights: { ...NO_POSITIONS, w10: 0.8 } });
    push({ type: "forecast.submitted", round: 1, fundId: "M", memberId: null, lower: 0.0395, upper: 0.0445 });
    push({ type: "round.locked", round: 1 });
    push({ type: "allocation.submitted", round: 1, fundId: "M", memberId: "m1", weights: { ...NO_POSITIONS, w30: 3 } }); // too late
    push(resolveLockedRound(state, windowFor("ep1")));

    push({ type: "round.opened", round: 2, episodeId: "ep2", offsetBp: 0, finalRound: true, runCertain: false });
    push({ type: "allocation.submitted", round: 2, fundId: "B", memberId: "b1", weights: { ...NO_POSITIONS, equityFutures: 0.7, w10: 0.3 } });
    push({ type: "forecast.submitted", round: 2, fundId: "M", memberId: null, lower: 0.04, upper: 0.043 });
    push({ type: "round.locked", round: 2 });
    push(resolveLockedRound(state, windowFor("ep2")));
    return { log, state };
  }

  it("numbers events in order and ignores input after the lock", () => {
    const { log, state } = runSession();
    const seqs = log.all().map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    const r1 = log.all().find((e): e is Extract<SessionEvent, { type: "round.resolved" }> => e.type === "round.resolved")!;
    expect(r1.results.M!.sleeves.m1!.weights.w30).toBe(0);
    expect(state.history).toHaveLength(2);
  });

  it("keeps a member's drifted positions when they submit nothing", () => {
    const { log } = runSession();
    const resolved = log.all().filter((e): e is Extract<SessionEvent, { type: "round.resolved" }> => e.type === "round.resolved");
    expect(resolved[0]!.results.M!.sleeves.m1!.weights.w10).toBeGreaterThan(1);
    expect(resolved[1]!.results.M!.fundReturn).toBeGreaterThan(0.02); // still long 10s into a rally
  });

  it("replays the whole session exactly, bank run draws included", () => {
    const { log, state } = runSession();
    const { state: rebuilt, mismatches } = replay(log.all(), windowFor);
    expect(mismatches).toEqual([]);
    expect(JSON.stringify(rebuilt)).toEqual(JSON.stringify(state));
  });

  it("catches a tampered result", () => {
    const { log } = runSession();
    const tampered = JSON.parse(JSON.stringify(log.all())) as SessionEvent[];
    const r = tampered.find((e): e is Extract<SessionEvent, { type: "round.resolved" }> => e.type === "round.resolved")!;
    r.results.M!.fundReturn += 0.01;
    const { mismatches } = replay(tampered, windowFor);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toMatchObject({ round: 1, fundId: "M", field: "fundReturn" });
  });

  it("scores the session, hides house funds, and applies forfeits and disqualification", () => {
    const { log, state } = runSession();
    const base = scoresFromState(state);
    expect(base.find((s) => s.id === "H")!.eligible).toBe(false);
    expect(base.find((s) => s.id === "M")!.forecastPoints).toBeGreaterThan(0);

    let sanctioned = state;
    sanctioned = reduce(sanctioned, { seq: 99, at: 0, type: "sanction.applied", fundIds: ["M"], kind: "forfeit", rounds: [2], note: "mirror pair upheld" });
    sanctioned = reduce(sanctioned, { seq: 100, at: 0, type: "sanction.applied", fundIds: ["B"], kind: "disqualify", rounds: [], note: "test" });
    const after = scoresFromState(sanctioned);
    const m0 = base.find((s) => s.id === "M")!, m1 = after.find((s) => s.id === "M")!;
    expect(m1.roundPoints).toBeLessThan(m0.roundPoints);
    expect(after.find((s) => s.id === "B")!.eligible).toBe(false);
    void log;
  });
});
