import { BP } from "../core/units.ts";
import { dv01PerDollar } from "../pricing/bond.ts";
import { type Curve, TENORS } from "../pricing/curve.ts";
import { type SleeveWeights, steepenerLegDv01 } from "../pricing/instruments.ts";
import type { Role } from "../roles/mandates.ts";
import { clusterPValue, type RoundMatches, surprisingPairs } from "./scaling.ts";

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
 * using at least 70% of their limits, in at least 3 rounds. With a
 * false-flag budget alpha, the pair's matches must also be too consistent to
 * be chance (see scaling.ts); without one, the fixed rule alone applies.
 */
export function detectMirrorPairs(
  vectorsByRound: ReadonlyArray<ReadonlyArray<RiskVector>>,
  opts: { cosineMax: number; limitUseMin: number; roundsMin: number; alpha?: number } = { cosineMax: -0.8, limitUseMin: 0.7, roundsMin: 3 },
): Flag[] {
  const data: RoundMatches[] = [];
  const cosines = new Map<string, number[]>();
  for (const vectors of vectorsByRound) {
    const eligible = vectors.filter((v) => v.limitUse >= opts.limitUseMin);
    const matches: Array<[string, string]> = [];
    for (let i = 0; i < eligible.length; i += 1) {
      for (let j = i + 1; j < eligible.length; j += 1) {
        const a = eligible[i]!, b = eligible[j]!;
        const c = cosine(a.x, b.x);
        if (c > opts.cosineMax) continue;
        matches.push([a.fundId, b.fundId]);
        const k = pairKey(a.fundId, b.fundId);
        cosines.set(k, [...(cosines.get(k) ?? []), c]);
      }
    }
    data.push({ round: vectors[0]?.round ?? data.length + 1, eligible: eligible.map((v) => v.fundId), matches });
  }
  return pairFlags(data, opts.roundsMin, opts.alpha).map(({ a, b, rounds, pValue }) => {
    const cos = cosines.get(pairKey(a, b))!;
    return {
      monitor: "mirrorPair" as const,
      subjects: [a, b].sort(),
      rounds,
      detail: `cos ${Math.min(...cos).toFixed(2)} to ${Math.max(...cos).toFixed(2)} in ${rounds.length} rounds, both at ${Math.round(opts.limitUseMin * 100)}%+ of limits${pValue === undefined ? "" : `; chance ${formatP(pValue)}`}`,
      action: "review" as const,
    };
  });
}

/** Pairs meeting the fixed floor, and the chance test when a budget is set. */
function pairFlags(data: readonly RoundMatches[], roundsMin: number, alpha?: number): Array<{ a: string; b: string; rounds: number[]; pValue?: number }> {
  if (alpha !== undefined) return surprisingPairs(data, alpha, roundsMin);
  const hits = new Map<string, number[]>();
  for (const r of data) for (const [a, b] of r.matches) hits.set(pairKey(a, b), [...(hits.get(pairKey(a, b)) ?? []), r.round]);
  return [...hits.entries()]
    .filter(([, rounds]) => rounds.length >= roundsMin)
    .map(([k, rounds]) => {
      const [a, b] = k.split("|") as [string, string];
      return { a, b, rounds };
    });
}

const formatP = (p: number) => (p < 1e-4 ? p.toExponential(1) : p.toFixed(4));

/**
 * Above this many bidding funds, the crowd near the stop-out makes a
 * single-auction cluster test raise false flags (phase 3 calibration), so
 * only the session-level ring test runs.
 */
export const AUCTION_CLUSTER_MAX_BIDDERS = 15;

/**
 * Auction clusters: at least 3 human funds bidding within 0.5bp of each
 * other, at least 2bp above when-issued. Agent bids are excluded upstream.
 * With a budget alpha, the cluster must also be unlikely given how many
 * funds bid and how widely their bids spread.
 */
export function detectAuctionClusters(
  round: number,
  bids: ReadonlyArray<{ fundId: string; yield: number }>,
  whenIssued: number,
  opts: { clusterBp: number; aboveWiBp: number; fundsMin: number; alpha?: number } = { clusterBp: 0.5, aboveWiBp: 2, fundsMin: 3 },
): Flag[] {
  const high = bids
    .filter((b) => (b.yield - whenIssued) / BP >= opts.aboveWiBp - 1e-9)
    .sort((a, b) => a.yield - b.yield);
  let best: string[] = [];
  let bounds: [number, number] = [0, 0];
  for (let i = 0; i < high.length; i += 1) {
    const funds = new Set<string>();
    let j = i;
    for (; j < high.length && (high[j]!.yield - high[i]!.yield) / BP <= opts.clusterBp + 1e-9; j += 1) funds.add(high[j]!.fundId);
    if (funds.size > best.length) {
      best = [...funds];
      bounds = [high[i]!.yield, high[j - 1]!.yield];
    }
  }
  if (best.length < opts.fundsMin) return [];
  let chance = "";
  if (opts.alpha !== undefined) {
    // Funds bidding in same-width windows on either side of the cluster.
    const tick = 0.1;
    const W = opts.clusterBp + tick;
    const lo = bounds[0] / BP, hi = bounds[1] / BP;
    const fundsIn = (a: number, b: number) => new Set(bids.filter((x) => x.yield / BP >= a - 1e-9 && x.yield / BP < b - 1e-9).map((x) => x.fundId)).size;
    const side: number[] = [];
    for (let k = 1; k <= 4; k += 1) side.push(fundsIn(lo - k * W, lo - (k - 1) * W), fundsIn(hi + tick + (k - 1) * W, hi + tick + k * W));
    const ys = bids.map((b) => b.yield / BP);
    const span = Math.max(Math.max(...ys) - Math.min(...ys), 2);
    const funds = new Set(bids.map((b) => b.fundId)).size;
    const lambda = Math.max(side.reduce((a, b) => a + b, 0) / side.length, (funds * W) / span);
    const p = clusterPValue(best.length, lambda, span / W);
    if (p > opts.alpha) return [];
    chance = `; chance ${formatP(p)}`;
  }
  return [{ monitor: "auctionCluster", subjects: best.sort(), rounds: [round], detail: `${best.length} funds within ${opts.clusterBp}bp, ${opts.aboveWiBp}bp+ above WI${chance}`, action: "review" }];
}

/**
 * Auction rings across a session's auctions: funds that keep bidding within
 * `clusterBp` of each other, at least `aboveWiBp` above when-issued, in
 * auction after auction. In each auction, two such funds match; pairs that
 * match too often to be chance (same test as the other pairwise monitors)
 * are joined into rings, and rings of at least `fundsMin` funds are flagged.
 * With 2 or 3 auctions a session, one auction alone cannot separate a ring
 * from the crowd near the stop-out; repetition can.
 */
export function detectAuctionRings(
  auctions: ReadonlyArray<{ round: number; whenIssued: number; bids: ReadonlyArray<{ fundId: string; yield: number }> }>,
  opts: { clusterBp: number; aboveWiBp: number; fundsMin: number; roundsMin?: number; alpha: number },
): Flag[] {
  const data: RoundMatches[] = auctions.map((a) => {
    const high = new Map<string, number[]>();
    for (const b of a.bids) {
      if ((b.yield - a.whenIssued) / BP < opts.aboveWiBp - 1e-9) continue;
      high.set(b.fundId, [...(high.get(b.fundId) ?? []), b.yield]);
    }
    const ids = [...high.keys()];
    const matches: Array<[string, string]> = [];
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const close = high.get(ids[i]!)!.some((x) => high.get(ids[j]!)!.some((y) => Math.abs(x - y) / BP <= opts.clusterBp + 1e-9));
        if (close) matches.push([ids[i]!, ids[j]!]);
      }
    }
    return { round: a.round, eligible: ids, matches };
  });
  const pairs = surprisingPairs(data, opts.alpha, opts.roundsMin ?? Math.min(2, auctions.length));

  // Join significant pairs into rings.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const r = find(p);
    parent.set(x, r);
    return r;
  };
  for (const { a, b } of pairs) parent.set(find(a), find(b));
  const rings = new Map<string, Set<string>>();
  for (const { a, b } of pairs) {
    const r = find(a);
    const set = rings.get(r) ?? new Set<string>();
    set.add(a);
    set.add(b);
    rings.set(r, set);
  }
  return [...rings.values()]
    .filter((ring) => ring.size >= opts.fundsMin)
    .map((ring) => {
      const members = [...ring].sort();
      const inRing = pairs.filter((p) => ring.has(p.a));
      const rounds = [...new Set(inRing.flatMap((p) => p.rounds))].sort((x, y) => x - y);
      const pMax = Math.max(...inRing.map((p) => p.pValue));
      return {
        monitor: "auctionCluster" as const,
        subjects: members,
        rounds,
        detail: `${members.length} funds bidding within ${opts.clusterBp}bp of each other, ${opts.aboveWiBp}bp+ above WI, in ${rounds.length} auctions; chance ${formatP(pMax)} or less per pair`,
        action: "review" as const,
      };
    });
}

export interface Submission {
  fundId: string;
  round: number;
  /** Submission time in milliseconds. */
  atMs: number;
  /**
   * The position compared: the risk vector, or better its active part (the
   * risk vector minus the benchmark's), so funds that hold the benchmark do
   * not match each other.
   */
  x: readonly number[];
}

export interface CopyThresholds {
  secondsMax: number;
  cosineMin: number;
  roundsMin: number;
  /** Positions smaller than this (vector length) are not compared. */
  normMin?: number;
  /**
   * Sizes must also agree within this fraction. A copier reproduces the
   * size as well as the direction; in a role with only one or two
   * instruments, direction alone is shared by everyone tilting the same way.
   */
  sizeTolerance?: number;
}

const DEFAULT_COPY: Readonly<Record<"in_person" | "remote", CopyThresholds>> = {
  in_person: { secondsMax: 10, cosineMin: 0.99, roundsMin: 3, normMin: 0.06, sizeTolerance: 0.05 },
  remote: { secondsMax: 20, cosineMin: 0.99, roundsMin: 2, normMin: 0.06, sizeTolerance: 0.05 },
};

/**
 * Copy timing: one fund submitting a near-identical active position
 * (cos >= 0.99) within seconds of another, repeatedly. In person: 10s and 3
 * rounds; remote: 20s and 2 rounds. With a budget alpha, the pair must also
 * match too often to be chance.
 */
export function detectCopyTiming(
  submissionsByRound: ReadonlyArray<ReadonlyArray<Submission>>,
  format: "in_person" | "remote" | "hybrid",
  thresholds: Readonly<Record<"in_person" | "remote", CopyThresholds>> = DEFAULT_COPY,
  alpha?: number,
): Flag[] {
  const t = thresholds[format === "in_person" ? "in_person" : "remote"];
  const norm = (x: readonly number[]) => Math.sqrt(x.reduce((s, v) => s + v * v, 0));
  const data: RoundMatches[] = submissionsByRound.map((subs, i) => {
    const eligible = subs.filter((s) => norm(s.x) >= (t.normMin ?? 0) && norm(s.x) > 0);
    const matches: Array<[string, string]> = [];
    for (let a = 0; a < eligible.length; a += 1) {
      for (let b = a + 1; b < eligible.length; b += 1) {
        const x = eligible[a]!, y = eligible[b]!;
        if (Math.abs(x.atMs - y.atMs) > t.secondsMax * 1000) continue;
        if (cosine(x.x, y.x) < t.cosineMin) continue;
        if (t.sizeTolerance !== undefined && Math.abs(norm(x.x) / norm(y.x) - 1) > t.sizeTolerance) continue;
        matches.push([x.fundId, y.fundId]);
      }
    }
    return { round: subs[0]?.round ?? i + 1, eligible: eligible.map((s) => s.fundId), matches };
  });
  return pairFlags(data, t.roundsMin, alpha).map(({ a, b, rounds, pValue }) => ({
    monitor: "copyTiming" as const,
    subjects: [a, b].sort(),
    rounds,
    detail: `near-identical positions within ${t.secondsMax}s in ${rounds.length} rounds${pValue === undefined ? "" : `; chance ${formatP(pValue)}`}`,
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
