import { BP } from "../core/units.ts";
import { dv01PerDollar } from "../pricing/bond.ts";
import { type Curve, TENORS } from "../pricing/curve.ts";
import { type SleeveWeights, steepenerLegDv01 } from "../pricing/instruments.ts";
import type { Role } from "../roles/mandates.ts";

export type MonitorName = "mirrorPair" | "auctionCluster" | "copyTiming" | "accountIntegrity";

export interface Flag {
  monitor: MonitorName;
  /** Funds, players, tokens, or devices involved. */
  subjects: string[];
  rounds: number[];
  detail: string;
  /** What the facilitator is asked to do; a person makes every sanction decision. */
  action: "review" | "warning" | "block";
}

/**
 * Limits each risk vector is divided by, per $100M of capital. Roles without
 * a DV01 limit use the most DV01 their bond limits allow.
 */
export const RISK_SCALE: Readonly<Record<Role, { dv01Per100M: number; equity: number }>> = {
  macro: { dv01Per100M: 300_000, equity: 2 },
  bank: { dv01Per100M: 100_000, equity: 1 },
  pension: { dv01Per100M: 250_000, equity: 0.5 },
  balanced: { dv01Per100M: 85_000, equity: 0.8 },
};

export interface RiskVector {
  fundId: string;
  round: number;
  /** DV01 in the 2y, 10y, and 30y, and equity exposure, each over the role's limit. */
  x: [number, number, number, number];
  /** Share of the role's limits in use: the larger of gross DV01 and equity. */
  limitUse: number;
}

/** A fund's risk vector for a round (spec: Surveillance monitors). */
export function riskVector(
  fundId: string,
  round: number,
  role: Role,
  sleeves: ReadonlyArray<{ capital: number; weights: SleeveWeights }>,
  curve: Curve,
): RiskVector {
  const capital = sleeves.reduce((s, m) => s + m.capital, 0);
  const dv01 = { "2y": 0, "10y": 0, "30y": 0 };
  let equity = 0;
  for (const { capital: K, weights: w } of sleeves) {
    dv01["2y"] += w.w2 * K * dv01PerDollar(curve["2y"], TENORS["2y"], curve["2y"]);
    dv01["10y"] += w.w10 * K * dv01PerDollar(curve["10y"], TENORS["10y"], curve["10y"]);
    dv01["30y"] += w.w30 * K * dv01PerDollar(curve["30y"], TENORS["30y"], curve["30y"]);
    if (w.steepener !== 0) {
      const leg = steepenerLegDv01(w.steepener, K);
      dv01["2y"] += leg;
      dv01["10y"] -= leg;
    }
    equity += w.equityFutures * K;
  }
  const scale = RISK_SCALE[role];
  const per100M = (d: number) => (d / capital) * 1e8 / scale.dv01Per100M;
  const x: [number, number, number, number] = [per100M(dv01["2y"]), per100M(dv01["10y"]), per100M(dv01["30y"]), equity / capital / scale.equity];
  const limitUse = Math.max(Math.abs(x[0]) + Math.abs(x[1]) + Math.abs(x[2]), Math.abs(x[3]));
  return { fundId, round, x, limitUse };
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    na += a[i]! ** 2;
    nb += b[i]! ** 2;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Mirror pairs: two funds holding near-opposite risk (cos <= -0.8), both
 * using at least 70% of their limits, in at least 3 rounds.
 */
export function detectMirrorPairs(
  vectorsByRound: ReadonlyArray<ReadonlyArray<RiskVector>>,
  opts = { cosineMax: -0.8, limitUseMin: 0.7, roundsMin: 3 },
): Flag[] {
  const hits = new Map<string, { rounds: number[]; cos: number[] }>();
  for (const vectors of vectorsByRound) {
    for (let i = 0; i < vectors.length; i += 1) {
      for (let j = i + 1; j < vectors.length; j += 1) {
        const a = vectors[i]!, b = vectors[j]!;
        if (a.limitUse < opts.limitUseMin || b.limitUse < opts.limitUseMin) continue;
        const c = cosine(a.x, b.x);
        if (c > opts.cosineMax) continue;
        const k = pairKey(a.fundId, b.fundId);
        const h = hits.get(k) ?? { rounds: [], cos: [] };
        h.rounds.push(a.round);
        h.cos.push(c);
        hits.set(k, h);
      }
    }
  }
  return [...hits.entries()]
    .filter(([, h]) => h.rounds.length >= opts.roundsMin)
    .map(([k, h]) => ({
      monitor: "mirrorPair" as const,
      subjects: k.split("|"),
      rounds: h.rounds,
      detail: `cos ${Math.min(...h.cos).toFixed(2)} to ${Math.max(...h.cos).toFixed(2)} in ${h.rounds.length} rounds, both at 70%+ of limits`,
      action: "review" as const,
    }));
}

/**
 * Auction clusters: at least 3 human funds bidding within 0.5bp of each
 * other, at least 2bp above when-issued. Agent bids are excluded upstream.
 */
export function detectAuctionClusters(
  round: number,
  bids: ReadonlyArray<{ fundId: string; yield: number }>,
  whenIssued: number,
  opts = { clusterBp: 0.5, aboveWiBp: 2, fundsMin: 3 },
): Flag[] {
  const high = bids
    .filter((b) => (b.yield - whenIssued) / BP >= opts.aboveWiBp - 1e-9)
    .sort((a, b) => a.yield - b.yield);
  let best: string[] = [];
  for (let i = 0; i < high.length; i += 1) {
    const funds = new Set<string>();
    for (let j = i; j < high.length && (high[j]!.yield - high[i]!.yield) / BP <= opts.clusterBp + 1e-9; j += 1) funds.add(high[j]!.fundId);
    if (funds.size > best.length) best = [...funds];
  }
  return best.length >= opts.fundsMin
    ? [{ monitor: "auctionCluster", subjects: best.sort(), rounds: [round], detail: `${best.length} funds within ${opts.clusterBp}bp, ${opts.aboveWiBp}bp+ above WI`, action: "review" }]
    : [];
}

export interface Submission {
  fundId: string;
  round: number;
  /** Submission time in milliseconds. */
  atMs: number;
  x: readonly number[];
}

/**
 * Copy timing: one fund submitting a near-identical position (cos >= 0.95)
 * within seconds of another, repeatedly. In person: 15s and 3 rounds;
 * remote: 30s and 2 rounds.
 */
export function detectCopyTiming(
  submissionsByRound: ReadonlyArray<ReadonlyArray<Submission>>,
  format: "in_person" | "remote" | "hybrid",
): Flag[] {
  const opts = format === "in_person" ? { seconds: 15, rounds: 3 } : { seconds: 30, rounds: 2 };
  const hits = new Map<string, number[]>();
  for (const subs of submissionsByRound) {
    for (let i = 0; i < subs.length; i += 1) {
      for (let j = i + 1; j < subs.length; j += 1) {
        const a = subs[i]!, b = subs[j]!;
        if (Math.abs(a.atMs - b.atMs) > opts.seconds * 1000) continue;
        if (cosine(a.x, b.x) < 0.95) continue;
        const k = pairKey(a.fundId, b.fundId);
        hits.set(k, [...(hits.get(k) ?? []), a.round]);
      }
    }
  }
  return [...hits.entries()]
    .filter(([, rounds]) => rounds.length >= opts.rounds)
    .map(([k, rounds]) => ({
      monitor: "copyTiming" as const,
      subjects: k.split("|"),
      rounds,
      detail: `near-identical positions within ${opts.seconds}s in ${rounds.length} rounds`,
      action: "warning" as const,
    }));
}

export interface Connection {
  playerId: string;
  token: string;
  deviceId: string;
  fundId: string;
  rosterName: string;
}

/** Account integrity: a token on two devices, a device for two players, or a roster name on two funds. */
export function detectAccountIntegrity(connections: readonly Connection[]): Flag[] {
  const flags: Flag[] = [];
  const group = <K extends keyof Connection>(key: K, value: K) => {
    const m = new Map<string, Set<string>>();
    for (const c of connections) {
      const s = m.get(c[key]) ?? new Set<string>();
      s.add(c[value]);
      m.set(c[key], s);
    }
    return [...m.entries()].filter(([, s]) => s.size > 1);
  };
  for (const [token, devices] of group("token", "deviceId")) {
    flags.push({ monitor: "accountIntegrity", subjects: [token, ...devices], rounds: [], detail: "one player token active on two devices", action: "block" });
  }
  for (const [device, players] of group("deviceId", "playerId")) {
    flags.push({ monitor: "accountIntegrity", subjects: [device, ...players], rounds: [], detail: "one device tied to two players", action: "block" });
  }
  for (const [name, funds] of group("rosterName", "fundId")) {
    flags.push({ monitor: "accountIntegrity", subjects: [name, ...funds], rounds: [], detail: "one roster name on two funds", action: "review" });
  }
  return flags;
}
