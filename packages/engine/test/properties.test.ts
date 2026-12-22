import { describe, expect, it } from "vitest";
import {
  BP,
  type BidderClass,
  checkAllocation,
  clearAuction,
  type CompetitiveBid,
  convexity,
  createRng,
  type Curve,
  dirtyPrice,
  type FundState,
  intervalScore,
  modifiedDuration,
  NO_POSITIONS,
  percentileRanks,
  REGIMES,
  regimeSpec,
  resolveBankRound,
  resolveFundRound,
  type Role,
  type Rng,
  scoreSession,
  type SleeveState,
  type SleeveWeights,
  syntheticWindow,
  windowStart,
} from "../src/index.ts";

/**
 * Invariants checked on many seeded random cases, so a change that breaks
 * one shows up with the case that broke it. Each property names its seed;
 * a failure message carries the case number.
 */
const CASES = 300;

function cases(seed: string, n: number, run: (rng: Rng, i: number) => void): void {
  const rng = createRng(seed);
  for (let i = 0; i < n; i += 1) {
    try {
      run(rng, i);
    } catch (err) {
      throw new Error(`${seed} case ${i}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

describe("auction clearing", () => {
  it("never sells more than the offering, fills below the stop-out in full, and nothing above it", () => {
    const classes: BidderClass[] = ["dealer", "direct", "indirect"];
    cases("prop:auction", CASES, (rng) => {
      const offering = Math.round(rng.uniform(1e9, 4e10));
      const whenIssued = rng.uniform(0.01, 0.06);
      const competitive: CompetitiveBid[] = Array.from({ length: 1 + Math.floor(rng.next() * 30) }, (_, i) => ({
        bidder: `c${i}`,
        bidderClass: classes[Math.floor(rng.next() * 3)]!,
        yield: whenIssued + Math.round(rng.uniform(-40, 60)) * 0.1 * BP,
        size: Math.round(rng.uniform(1e6, 0.4 * offering)),
      }));
      const nonCompetitive = Array.from({ length: Math.floor(rng.next() * 5) }, (_, i) => ({ bidder: `n${i}`, size: Math.round(rng.uniform(1e5, 1e7)) }));
      // The 35% award cap applies unless a round sets another.
      const awardCap = rng.next() < 0.5 ? 0.35 : rng.uniform(0.2, 1);
      const r = clearAuction({ offering, whenIssued, competitive, nonCompetitive, awardCap });
      const cap = awardCap * offering;

      const total = Object.values(r.awards).reduce((s, x) => s + x, 0);
      expect(total).toBeLessThanOrEqual(offering * (1 + 1e-9));
      expect(Math.abs(total - r.accepted)).toBeLessThan(1e-3 * Math.max(1, offering) * 1e-6 + 1);
      expect(r.unsold).toBeGreaterThanOrEqual(-1e-6);
      expect(r.allottedAtHigh).toBeGreaterThanOrEqual(0);
      expect(r.allottedAtHigh).toBeLessThanOrEqual(1 + 1e-12);
      expect(r.tailBp).toBeCloseTo((r.stopOut - whenIssued) / BP, 9);
      for (const x of Object.values(r.awards)) expect(x).toBeGreaterThanOrEqual(0);
      for (const x of Object.values(r.awards)) expect(x).toBeLessThanOrEqual(cap * (1 + 1e-9));
      for (const b of competitive) {
        const got = r.awards[b.bidder] ?? 0;
        if (b.yield > r.stopOut + 1e-12) expect(got).toBe(0);
        if (b.yield < r.stopOut - 1e-12) expect(got).toBeCloseTo(Math.min(b.size, cap), 3);
      }
      const demand = competitive.reduce((s, b) => s + Math.min(b.size, cap), 0) + nonCompetitive.reduce((s, b) => s + Math.min(b.size, 10e6), 0);
      if (demand >= offering * 1.0001) expect(r.unsold).toBeLessThan(1);
    });
  });
});

describe("ranks and scores", () => {
  it("ranks in [0, 1], keeps order, and gives ties the same percentile", () => {
    cases("prop:ranks", CASES, (rng) => {
      const n = 1 + Math.floor(rng.next() * 40);
      const xs = Array.from({ length: n }, () => (rng.next() < 0.2 ? 0 : Math.round(rng.normal() * 4) / 2));
      const p = percentileRanks(xs);
      for (let i = 0; i < n; i += 1) {
        expect(p[i]!).toBeGreaterThanOrEqual(0);
        expect(p[i]!).toBeLessThanOrEqual(1);
        for (let j = 0; j < n; j += 1) {
          if (xs[i]! > xs[j]!) expect(p[i]!).toBeGreaterThan(p[j]!);
          if (xs[i] === xs[j]) expect(p[i]).toBe(p[j]);
        }
      }
      if (n > 1) expect(p.reduce((s, x) => s + x, 0)).toBeCloseTo(n / 2, 9);
    });
  });

  it("scores an interval at its width inside and ten times the miss outside", () => {
    cases("prop:interval", CASES, (rng) => {
      const lower = rng.uniform(-50, 50);
      const upper = lower + rng.uniform(0, 80);
      const outcome = rng.uniform(-150, 150);
      const s = intervalScore(lower, upper, outcome);
      const miss = Math.max(0, lower - outcome, outcome - upper);
      expect(s).toBeCloseTo(upper - lower + 10 * miss, 9);
      expect(s).toBeGreaterThanOrEqual(upper - lower);
    });
  });

  it("keeps a session's points inside 1,000 before penalties and never ranks a penalty up", () => {
    cases("prop:session", 100, (rng) => {
      const n = 2 + Math.floor(rng.next() * 30);
      const rounds = 3 + Math.floor(rng.next() * 9);
      const zero = { blowUps: 0, marginShortfalls: 0, marginShortfallPoints: 0, drawdownStops: 0 };
      const history = Array.from({ length: rounds }, () =>
        Array.from({ length: n }, (_, i) => ({
          id: `F${i}`,
          visible: true,
          normalizedExcess: rng.normal(),
          forecastIntervalScore: rng.next() < 0.1 ? null : rng.uniform(5, 200),
          penalties: rng.next() < 0.05 ? { ...zero, drawdownStops: 1 } : zero,
        })),
      );
      for (const s of scoreSession(history)) {
        const gross = s.roundPoints + s.riskAdjustedPoints + s.forecastPoints;
        expect(gross).toBeGreaterThanOrEqual(-1e-9);
        expect(gross).toBeLessThanOrEqual(1000 + 1e-9);
        expect(s.total).toBeCloseTo(gross - s.penaltyPoints, 9);
        expect(s.penaltyPoints).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(s.irStar)).toBe(true);
      }
    });
  });
});

describe("bond pricing", () => {
  it("prices fall as yields rise, with positive duration and convexity", () => {
    cases("prop:bond", CASES, (rng) => {
      const coupon = rng.uniform(0, 0.08);
      const years = rng.uniform(0.3, 30);
      const y = rng.uniform(0.001, 0.1);
      const up = y + rng.uniform(1, 100) * BP;
      expect(dirtyPrice(coupon, years, up)).toBeLessThan(dirtyPrice(coupon, years, y));
      const d = modifiedDuration(coupon, years, y);
      expect(d).toBeGreaterThan(0);
      expect(d).toBeLessThanOrEqual(years + 1e-9);
      expect(convexity(coupon, years, y)).toBeGreaterThan(0);
    });
  });

  it("prices a bond at par when its yield equals its coupon on a coupon date", () => {
    cases("prop:par", 100, (rng) => {
      const c = rng.uniform(0.005, 0.08);
      const halfYears = 1 + Math.floor(rng.next() * 60);
      expect(dirtyPrice(c, halfYears / 2, c)).toBeCloseTo(100, 8);
    });
  });
});

const ROLES: Role[] = ["macro", "bank", "pension", "balanced"];
const KEYS = ["w2", "w10", "w30", "equityFutures", "steepener"] as const;
const randomWeights = (rng: Rng): SleeveWeights => {
  const w: SleeveWeights = { ...NO_POSITIONS };
  for (const k of KEYS) if (rng.next() < 0.6) w[k] = Math.round(rng.uniform(-0.5, 1.5) * 100) / 100;
  return w;
};

describe("allocation checks", () => {
  it("are scale-free in capital: the same weights pass or fail at any fund size", () => {
    cases("prop:alloc", CASES, (rng) => {
      const role = ROLES[Math.floor(rng.next() * 4)]!;
      const level = rng.uniform(0.005, 0.06);
      const curve: Curve = { "3m": level, "2y": level + 0.002, "5y": level + 0.004, "10y": level + 0.006, "30y": level + 0.008 };
      const w = randomWeights(rng);
      const stress = rng.uniform(1, 4);
      const a = checkAllocation(role, w, 10e6, curve, stress);
      const b = checkAllocation(role, w, 1e9, curve, stress);
      expect(a.ok).toBe(b.ok);
      expect(a.ok).toBe(a.violations.length === 0);
      expect(b.initialMargin).toBeCloseTo(a.initialMargin * 100, 3);
      expect(a.dv01Per100M).toBeCloseTo(b.dv01Per100M, 6);
    });
  });
});

describe("round resolution", () => {
  it("gives finite results for any allowed book in any regime, including a member with no capital", () => {
    let resolved = 0;
    cases("prop:resolve", 120, (rng, i) => {
      const regime = REGIMES[Math.floor(rng.next() * REGIMES.length)]!;
      const win = syntheticWindow(`prop-${i}`, regimeSpec(regime, rng, `prop-${i}`));
      const role = ROLES[Math.floor(rng.next() * 4)]!;
      const start = windowStart(win);
      const capital = rng.uniform(5e6, 1e9);
      const shares = rng.next() < 0.3 ? [1] : [0.5, 0.5, 0];
      const members = shares.map((share, j) => {
        let target = randomWeights(rng);
        if (!checkAllocation(role, target, Math.max(1, share * capital), start.curve, 1).ok) target = { ...NO_POSITIONS };
        const sleeve: SleeveState = { memberId: `m${j}`, capital: share * capital, weights: { ...NO_POSITIONS }, index: 1, peak: 1, activeIndex: 1, activePeak: 1, halfCapital: false };
        return { sleeve, target };
      });
      const fund: FundState = { fundId: "F", role, tier: "mid", originalCapital: capital, index: 1, peak: 1 };
      const r =
        role === "bank"
          ? resolveBankRound({ fund, members, window: win, bank: { tag: rng.next() < 0.5 ? "afs" : "htm", book: [], runCertain: rng.next() < 0.2, rng, finalRound: rng.next() < 0.3 } })
          : resolveFundRound({ fund, members, window: win });
      expect(Number.isFinite(r.fundReturn)).toBe(true);
      expect(Number.isFinite(r.normalizedExcess)).toBe(true);
      expect(r.penaltyPoints).toBeGreaterThanOrEqual(0);
      for (const m of r.members) {
        expect(Number.isFinite(m.next.capital)).toBe(true);
        expect(m.next.capital).toBeGreaterThanOrEqual(0);
        for (const k of KEYS) expect(Number.isFinite(m.next.weights[k])).toBe(true);
      }
      resolved += 1;
    });
    expect(resolved).toBe(120);
  });
});
