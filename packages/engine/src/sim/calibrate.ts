import { type SessionMetrics, type SimConfig, simulateSession } from "./runSession.ts";

/**
 * Calibration targets (spec: Calibration). Each is checked against a batch
 * of simulated sessions; the report says which hold. Targets for auctions
 * follow recent 10-year auctions (bid-to-cover about 2.3 to 2.7, tails
 * within a few bp and near zero on average); the rest are game-balance aims.
 */
export interface Targets {
  bidToCover: [number, number];
  meanTailBp: [number, number];
  /** Expected false flags per session, all monitors together. */
  falseFlagsPerSession: number;
  /** Planted colluders caught, by monitor. */
  detectionMin: number;
  /** Informed bots (65% right on direction) beat random bots by at least this much average percentile. */
  skillEdgeMin: number;
  /** Gamblers average below the median. */
  gamblerPercentileMax: number;
}

export const TARGETS: Targets = {
  bidToCover: [2.2, 2.8],
  meanTailBp: [-0.5, 1],
  falseFlagsPerSession: 0.5,
  detectionMin: 0.8,
  skillEdgeMin: 0.1,
  gamblerPercentileMax: 0.5,
};

export interface BatchSummary {
  sessions: number;
  players: number;
  secondsPerSession: number;
  auction: { bidToCover: Stat; tailBp: Stat; playerShare: Stat; agentOnlyCover: Stat };
  falseFlagsPerSession: number;
  falseFlagsByMonitor: Record<string, number>;
  detection: Record<string, { planted: number; caught: number }>;
  byStrategy: Record<string, GroupStats>;
  byRole: Record<string, GroupStats>;
  /** Member-rounds ending in a drawdown stop, and fund-rounds with a margin shortfall or blow-up. */
  rates: { drawdownStop: number; marginShortfall: number; blowUp: number };
}

export interface Stat {
  mean: number;
  sd: number;
  p10: number;
  p50: number;
  p90: number;
}

export interface GroupStats {
  funds: number;
  meanPercentile: number;
  drawdownStopRate: number;
  marginShortfallRate: number;
  blowUpsPerFund: number;
  returnPct: Stat;
}

export function stat(xs: readonly number[]): Stat {
  if (xs.length === 0) return { mean: NaN, sd: NaN, p10: NaN, p50: NaN, p90: NaN };
  const s = [...xs].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const sd = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, s.length - 1));
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  return { mean, sd, p10: q(0.1), p50: q(0.5), p90: q(0.9) };
}

/** Run a batch of sessions with consecutive seeds and summarize them. */
export function runBatch(base: Omit<SimConfig, "seed">, sessions: number, seedPrefix = "cal", now: () => number = () => 0): BatchSummary {
  const t0 = now();
  const runs: SessionMetrics[] = [];
  for (let i = 0; i < sessions; i += 1) runs.push(simulateSession({ ...base, seed: `${seedPrefix}-${base.players}-${i}` }));
  return summarize(runs, (now() - t0) / 1000 / sessions);
}

export function summarize(runs: readonly SessionMetrics[], secondsPerSession = 0): BatchSummary {
  const auctions = runs.flatMap((r) => r.auctions);
  const falseFlagsByMonitor: Record<string, number> = {};
  for (const r of runs) for (const f of r.falseFlags) falseFlagsByMonitor[f.monitor] = (falseFlagsByMonitor[f.monitor] ?? 0) + 1 / runs.length;
  const detection: BatchSummary["detection"] = {};
  for (const r of runs) {
    for (const p of r.planted) {
      const d = (detection[p.kind] ??= { planted: 0, caught: 0 });
      d.planted += 1;
      d.caught += p.detected ? 1 : 0;
    }
  }

  const groups = (key: (f: SessionMetrics["funds"][number]) => string | null): Record<string, GroupStats> => {
    const acc: Record<string, { pct: number[]; ret: number[]; dd: number; mr: number; mc: number; fr: number; bu: number }> = {};
    for (const r of runs) {
      for (const f of r.funds) {
        const k = key(f);
        const p = r.perFund[f.fundId];
        if (k === null || !f.visible || !p) continue;
        const a = (acc[k] ??= { pct: [], ret: [], dd: 0, mr: 0, mc: 0, fr: 0, bu: 0 });
        a.pct.push(r.percentile[f.fundId]!);
        a.ret.push(100 * (p.finalIndex - 1));
        a.dd += p.drawdownStops;
        a.mr += p.memberRounds;
        a.mc += p.marginShortfalls;
        a.fr += r.rounds;
        a.bu += p.blowUps;
      }
    }
    return Object.fromEntries(
      Object.entries(acc).map(([k, a]) => [
        k,
        {
          funds: a.pct.length,
          meanPercentile: a.pct.reduce((x, y) => x + y, 0) / a.pct.length,
          drawdownStopRate: a.dd / Math.max(1, a.mr),
          marginShortfallRate: a.mc / Math.max(1, a.fr),
          blowUpsPerFund: a.bu / a.pct.length,
          returnPct: stat(a.ret),
        },
      ]),
    );
  };

  const memberRounds = runs.reduce((s, r) => s + Object.values(r.perFund).reduce((x, p) => x + p.memberRounds, 0), 0);
  const fundRounds = runs.reduce((s, r) => s + r.fundRounds, 0);
  return {
    sessions: runs.length,
    players: runs[0]?.players ?? 0,
    secondsPerSession,
    auction: {
      bidToCover: stat(auctions.map((a) => a.bidToCover)),
      tailBp: stat(auctions.map((a) => a.tailBp)),
      playerShare: stat(auctions.map((a) => a.playerShare)),
      agentOnlyCover: stat(auctions.map((a) => a.agentOnlyCover)),
    },
    falseFlagsPerSession: runs.reduce((s, r) => s + r.falseFlags.length, 0) / runs.length,
    falseFlagsByMonitor,
    detection,
    byStrategy: groups((f) => (f.strategy.startsWith("house:") || f.strategy === "colluder" ? null : f.strategy)),
    byRole: groups((f) => (f.strategy === "colluder" ? null : f.role)),
    rates: {
      drawdownStop: runs.reduce((s, r) => s + r.drawdownStops, 0) / Math.max(1, memberRounds),
      marginShortfall: runs.reduce((s, r) => s + r.marginShortfalls, 0) / Math.max(1, fundRounds),
      blowUp: runs.reduce((s, r) => s + r.blowUps, 0) / Math.max(1, fundRounds),
    },
  };
}

export interface TargetCheck {
  name: string;
  value: number;
  target: string;
  ok: boolean;
}

export function checkTargets(s: BatchSummary, t: Targets = TARGETS): TargetCheck[] {
  const checks: TargetCheck[] = [];
  const range = (name: string, v: number, [lo, hi]: [number, number]) => checks.push({ name, value: v, target: `${lo} to ${hi}`, ok: v >= lo && v <= hi });
  if (s.auction.bidToCover.mean === s.auction.bidToCover.mean) {
    range("auction bid-to-cover (mean)", s.auction.bidToCover.mean, t.bidToCover);
    range("auction tail, bp (mean)", s.auction.tailBp.mean, t.meanTailBp);
  }
  checks.push({ name: "false flags per session", value: s.falseFlagsPerSession, target: `at most ${t.falseFlagsPerSession}`, ok: s.falseFlagsPerSession <= t.falseFlagsPerSession });
  for (const [kind, d] of Object.entries(s.detection)) {
    const rate = d.caught / d.planted;
    checks.push({ name: `${kind} colluders caught`, value: rate, target: `at least ${t.detectionMin}`, ok: rate >= t.detectionMin });
  }
  const inf = s.byStrategy.informed?.meanPercentile;
  const rnd = s.byStrategy.random?.meanPercentile;
  if (inf !== undefined && rnd !== undefined) {
    checks.push({ name: "skill edge (informed minus random, percentile)", value: inf - rnd, target: `at least ${t.skillEdgeMin}`, ok: inf - rnd >= t.skillEdgeMin });
  }
  const gam = s.byStrategy.gambler?.meanPercentile;
  if (gam !== undefined) checks.push({ name: "gambler percentile (mean)", value: gam, target: `at most ${t.gamblerPercentileMax}`, ok: gam <= t.gamblerPercentileMax });
  return checks;
}
