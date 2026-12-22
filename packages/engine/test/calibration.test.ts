import { describe, expect, it } from "vitest";
import {
  binomialTail,
  checkTargets,
  clusterPValue,
  createRng,
  detectAuctionRings,
  detectCopyTiming,
  detectMirrorPairs,
  fixedTiltTarget,
  checkAllocation,
  pairSurprises,
  poissonBinomialTail,
  poissonTail,
  preflight,
  REGIMES,
  regimeSpec,
  type RiskVector,
  runBatch,
  type SessionPlan,
  simulateSession,
  styleNoise,
  surprisingPairs,
  validateSyntheticSpec,
  validatePlan,
} from "../src/index.ts";

const BP = 1e-4;
const curve = { "3m": 0.04, "2y": 0.04, "5y": 0.041, "10y": 0.042, "30y": 0.045 };

describe("scale-aware flagging", () => {
  it("computes Poisson-binomial, binomial, and Poisson tails", () => {
    expect(poissonBinomialTail([0.5, 0.5], 1)).toBeCloseTo(0.75, 12);
    expect(poissonBinomialTail([0.2, 0.5, 0.9], 3)).toBeCloseTo(0.09, 12);
    expect(poissonBinomialTail([0.3], 0)).toBe(1);
    expect(poissonBinomialTail([0.3], 2)).toBe(0);
    expect(binomialTail(8, 0.5, 8)).toBeCloseTo(1 / 256, 12);
    expect(poissonTail(2, 1)).toBeCloseTo(1 - Math.exp(-2), 12);
    expect(clusterPValue(1, 3, 10)).toBe(1);
  });

  it("flags a pair that only matches each other, but not a herd that matches everyone", () => {
    const funds = ["A", "B", "C", "D", "E", "F", "G", "H"];
    // Each round: A-B match each other; C..H all match one another (a herd).
    const rounds = [1, 2, 3, 4, 5, 6].map((round) => {
      const herd = funds.slice(2);
      const matches: Array<[string, string]> = [["A", "B"]];
      for (let i = 0; i < herd.length; i += 1) for (let j = i + 1; j < herd.length; j += 1) matches.push([herd[i]!, herd[j]!]);
      return { round, eligible: funds, matches };
    });
    const { pairs, pairsTested } = pairSurprises(rounds, 3);
    expect(pairsTested).toBe(28);
    const ab = pairs.find((p) => p.a === "A" && p.b === "B")!;
    const cd = pairs.find((p) => p.a === "C" && p.b === "D")!;
    expect(ab.pValue).toBeLessThan(1e-6);
    // The herd matches 4 of 6 others every round, so 6 matches in 6 rounds is unremarkable.
    expect(cd.pValue).toBeGreaterThan(0.05);
    const flagged = surprisingPairs(rounds, 0.1, 3);
    expect(flagged.map((p) => `${p.a}${p.b}`)).toEqual(["AB"]);
  });

  it("does not flag coin-flippers who happen to oppose each other", () => {
    const rng = createRng("flip");
    let flags = 0;
    for (let s = 0; s < 20; s += 1) {
      const rounds: RiskVector[][] = [];
      for (let r = 1; r <= 8; r += 1) {
        rounds.push(
          Array.from({ length: 30 }, (_, i) => ({ fundId: `F${i}`, round: r, x: [0, rng.next() < 0.5 ? 0.9 : -0.9, 0, 0] as [number, number, number, number], limitUse: 0.9 })),
        );
      }
      flags += detectMirrorPairs(rounds, { cosineMax: -0.8, limitUseMin: 0.7, roundsMin: 3, alpha: 0.1 }).length;
      // Without the chance test, the fixed rule floods the queue.
      if (s === 0) expect(detectMirrorPairs(rounds).length).toBeGreaterThan(50);
    }
    expect(flags).toBeLessThanOrEqual(2);
  });

  it("requires copied positions to match in size as well as direction", () => {
    const sub = (fundId: string, round: number, atMs: number, scale: number) => ({ fundId, round, atMs, x: [0.1 * scale, -0.1 * scale, 0, 0] });
    const same = [1, 2, 3].map((r) => [sub("A", r, 0, 1), sub("B", r, 3000, 1)]);
    const bigger = [1, 2, 3].map((r) => [sub("A", r, 0, 1), sub("B", r, 3000, 1.5)]);
    expect(detectCopyTiming(same, "in_person")).toHaveLength(1);
    expect(detectCopyTiming(bigger, "in_person")).toHaveLength(0);
  });

  it("finds a pair that bids together in every auction among bidders who do not", () => {
    const rng = createRng("ring");
    // Most bids sit near when-issued; the pair returns to the same high yield in all four auctions.
    const auctions = [2, 4, 6, 8].map((round) => {
      const ringYield = 0.042 + 3.1 * BP + round * 0.1 * BP;
      const bids = [
        ...["R1", "R2"].map((fundId) => ({ fundId, yield: ringYield })),
        ...Array.from({ length: 12 }, (_, i) => ({ fundId: `F${i}`, yield: 0.042 + (Math.round(rng.uniform(-1, 3) * 10) / 10) * BP })),
      ];
      return { round, whenIssued: 0.042, bids };
    });
    const flags = detectAuctionRings(auctions, { clusterBp: 0.1, aboveWiBp: 2, fundsMin: 2, alpha: 0.05 });
    expect(flags).toHaveLength(1);
    expect(flags[0]!.subjects).toEqual(["R1", "R2"]);
  });
});

describe("regimes and bots", () => {
  it("draws valid fictional windows for every regime", () => {
    const rng = createRng("regimes");
    for (const regime of REGIMES) {
      for (let i = 0; i < 50; i += 1) expect(validateSyntheticSpec(regimeSpec(regime, rng, `${regime}-${i}`))).toEqual([]);
    }
  });

  it("keeps every bot target inside the role's mandate", () => {
    const rng = createRng("bots");
    for (const role of ["macro", "bank", "pension", "balanced"] as const) {
      for (let i = 0; i < 100; i += 1) {
        const w = fixedTiltTarget(role, rng.uniform(-1, 1), 1e8, curve, rng, rng.next() < 0.2, styleNoise(role, rng));
        expect(checkAllocation(role, w, 1e8, curve).ok).toBe(true);
      }
    }
  });

  it("lets a bank bot bet both ways without shorting", () => {
    const rng = createRng("bank-tilt");
    const none = { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 };
    const long = fixedTiltTarget("bank", 1, 1e8, curve, rng, false, none);
    const short = fixedTiltTarget("bank", -1, 1e8, curve, rng, false, none);
    expect(long.w10).toBeGreaterThan(0.9);
    expect(short.w10).toBe(0);
    expect(short.w2).toBeCloseTo(1, 12);
  });
});

describe("simulated sessions", () => {
  it("is deterministic for a seed and runs the whole session", () => {
    const a = simulateSession({ players: 12, seed: "det" });
    const b = simulateSession({ players: 12, seed: "det" });
    expect(a.total).toEqual(b.total);
    expect(a.rounds).toBe(6);
    expect(a.auctions.map((x) => x.round)).toEqual([2, 4]);
    expect(a.funds.filter((f) => f.visible).reduce((s, f) => s + f.members, 0)).toBe(12);
    expect(a.perRound).toHaveLength(6);
  });

  it("catches planted mirror and copy colluders without false flags", () => {
    const runs = [0, 1, 2, 3].map((i) => simulateSession({ players: 40, seed: `plant-${i}`, plant: { mirrorPairs: 1, copyPairs: 1 } }));
    const planted = runs.flatMap((r) => r.planted);
    expect(planted.filter((p) => p.kind === "mirrorPair").every((p) => p.detected)).toBe(true);
    expect(planted.filter((p) => p.kind === "copyTiming" && p.detected).length).toBeGreaterThanOrEqual(3);
    expect(runs.reduce((s, r) => s + r.falseFlags.length, 0)).toBeLessThanOrEqual(1);
  });

  it("summarizes a batch against the calibration targets", () => {
    const s = runBatch({ players: 20 }, 3, "batch");
    expect(s.sessions).toBe(3);
    expect(s.auction.bidToCover.mean).toBeGreaterThan(1.5);
    const names = checkTargets(s).map((c) => c.name);
    expect(names).toContain("auction bid-to-cover (mean)");
    expect(names).toContain("false flags per session");
  });
});

describe("preflight", () => {
  const spec = (endBp: number, peakVix: number) => ({
    seed: `pf-${endBp}`,
    tradingDays: 60,
    startCurvePct: { "3m": 4, "2y": 4, "5y": 4.1, "10y": 4.2, "30y": 4.5 },
    endShiftBp: endBp,
    waypoints: [],
    dailyNoiseBp: 4,
    vix: { start: 18, peak: peakVix, end: 20, peakAt: 0.5 },
    equity: { endReturnPct: endBp > 0 ? -20 : 3, dailyVolPct: 1.5 },
  });

  it("warns about a harsh round and a weak auction in a legal plan", () => {
    const plan: SessionPlan = {
      name: "harsh",
      preset: "standard",
      overrides: { auction: { agentDemandScale: 0.5 } },
      rounds: [
        { source: { kind: "fictional", spec: spec(10, 22) }, briefing: "quiet" },
        { source: { kind: "fictional", spec: spec(-5, 20) }, briefing: "quiet again" },
        { source: { kind: "fictional", spec: spec(150, 60) }, briefing: "crash", auction: { tailImpactKappa: 0.5 } },
      ],
    };
    expect(validatePlan(plan, { episodeIds: [], reservedWindows: [] }).errors).toEqual([]);
    const report = preflight(plan, { players: 20, sessions: 3 });
    expect(report.rounds).toHaveLength(3);
    expect(report.rounds[2]!.auction).not.toBeNull();
    expect(report.rounds[2]!.drawdownStopShare.mean).toBeGreaterThan(report.rounds[0]!.drawdownStopShare.mean);
    expect(report.warnings.some((w) => w.startsWith("Round 3"))).toBe(true);
  });
});
