import { createRng, type Rng } from "../core/rng.ts";
import { BP } from "../core/units.ts";
import type { AgentMarketState } from "../agents/auctionAgents.ts";
import { maxFeasibleAward, type PlayerAuctionBid } from "../auctions/roundAuction.ts";
import { assignHouseFunds, benchmarkWeights, houseFundCount, houseFundTarget, type HouseStrategy } from "../agents/houseFunds.ts";
import { type EpisodeFile, type MarketWindow, windowEnd, windowStart } from "../market/window.ts";
import { stressMultiplier } from "../pricing/costs.ts";
import type { SleeveWeights } from "../pricing/instruments.ts";
import type { Role } from "../roles/mandates.ts";
import type { Tier } from "../risk/limits.ts";
import type { RoundEntry } from "../scoring/session.ts";
import {
  autoAuctionRounds,
  autoRoundCount,
  type ParamOverrides,
  planWindowLoader,
  plannedRoundOpening,
  type PresetId,
  type ResolvedPlan,
  resolvePlan,
  type RoundPlan,
  type SessionPlan,
  sourceKey,
} from "../scenario/plan.ts";
import {
  clearRoundAuction,
  emptySession,
  type NewEvent,
  reduce,
  resolveLockedRound,
  scoresFromState,
  type SessionEvent,
  type SessionState,
  whenIssuedFor,
} from "../session/session.ts";
import { AUCTION_CLUSTER_MAX_BIDDERS, detectAuctionClusters, detectAuctionRings, detectCopyTiming, detectMirrorPairs, type Flag, type RiskVector, riskVector, type Submission } from "../surveillance/monitors.ts";
import {
  botAuctionBid,
  botForecast,
  botTarget,
  type BotView,
  DEFAULT_STRATEGY_MIX,
  fixedTiltTarget,
  type Strategy,
  styleNoise,
  submissionTimeMs,
} from "./bots.ts";
import { type Regime, REGIME_WEIGHTS, regimeSpec } from "./regimes.ts";

/** Colluding funds planted in a simulation, to measure how often the monitors catch them. */
export interface Plant {
  /** Pairs of macro funds taking opposite maximum bets every round. */
  mirrorPairs?: number;
  /** Pairs where one fund copies the other's position within seconds every round. */
  copyPairs?: number;
  /** Rings of funds bidding the same high yield in every auction. */
  auctionRings?: number;
  auctionRingSize?: number;
}

export interface SimConfig {
  players: number;
  seed: string;
  /**
   * A facilitator's plan to rehearse (preflight). Without one, the
   * simulator builds a standard-length plan of fictional regime windows.
   */
  plan?: SessionPlan;
  /** Loads curated episodes, needed only when the plan uses them. */
  loadEpisode?: (id: string) => EpisodeFile;
  preset?: PresetId;
  overrides?: ParamOverrides;
  format?: "in_person" | "remote" | "hybrid";
  strategyMix?: Readonly<Record<Strategy, number>>;
  /** How often the informed bot's signal of the 10y direction is right. */
  informedAccuracy?: number;
  /** Share of players who join a team rather than play solo. */
  teamShare?: number;
  regimeWeights?: Readonly<Partial<Record<Regime, number>>>;
  plant?: Plant;
}

export interface SimFund {
  fundId: string;
  role: Role;
  tier: Tier;
  members: number;
  strategy: Strategy | `house:${HouseStrategy}` | "colluder";
  visible: boolean;
}

export interface AuctionStat {
  round: number;
  bidToCover: number;
  tailBp: number;
  /** Share of the offering awarded to players. */
  playerShare: number;
  /** Agent demand alone, as a multiple of the offering. */
  agentOnlyCover: number;
}

export interface PlantedResult {
  kind: "mirrorPair" | "copyTiming" | "auctionCluster";
  subjects: string[];
  detected: boolean;
}

export interface FundStats {
  drawdownStops: number;
  marginShortfalls: number;
  blowUps: number;
  memberRounds: number;
  finalIndex: number;
}

export interface SessionMetrics {
  players: number;
  rounds: number;
  funds: SimFund[];
  /** Final percentile among visible funds (1 = first), by fund. */
  percentile: Record<string, number>;
  total: Record<string, number>;
  auctions: AuctionStat[];
  /** Flags on funds that were not planted: false flags. */
  falseFlags: Flag[];
  planted: PlantedResult[];
  fundRounds: number;
  marginShortfalls: number;
  blowUps: number;
  drawdownStops: number;
  regimes: Array<Regime | "planned">;
  perFund: Record<string, FundStats>;
  /** Penalty shares by round: member sleeves stopped, funds short of margin, funds blown up. */
  perRound: Array<{ round: number; drawdownStopShare: number; marginShortfallShare: number; blowUpShare: number; tenYearMoveBp: number }>;
  /** Every entrant's scoring inputs by round (hidden house funds included), so scoring parameters can be swept without simulating again. */
  scoringHistory: RoundEntry[][];
  /** Each round's window length in years. */
  roundDtYears: number[];
  /** What the monitors saw, so thresholds can be swept without simulating again. */
  monitorInputs: {
    vectorsByRound: RiskVector[][];
    submissionsByRound: Submission[][];
    auctions: Array<{ round: number; whenIssued: number; offering: number; bids: Array<{ fundId: string; yield: number; size: number }> }>;
    colluders: string[];
  };
}

function pick<T extends string>(weights: Readonly<Partial<Record<T, number>>>, rng: Rng): T {
  const entries = (Object.entries(weights) as [T, number][]).filter(([, w]) => w > 0);
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let x = rng.next() * total;
  for (const [k, w] of entries) if ((x -= w) < 0) return k;
  return entries[entries.length - 1]![0];
}

/** Roles in play by session size (spec: Scaling). */
export const rolesInPlay = (players: number): Role[] =>
  players < 13 ? ["macro", "balanced"] : players < 41 ? ["macro", "bank", "balanced"] : ["macro", "bank", "pension", "balanced"];

function logUniform(band: readonly [number, number], u: number): number {
  return Math.round(Math.exp(Math.log(band[0]) + u * (Math.log(band[1]) - Math.log(band[0]))) / 1e6) * 1e6;
}

/** A standard-length plan of fictional regime windows, with the standard auction rounds. */
function regimePlan(cfg: SimConfig, rng: Rng): { plan: SessionPlan; regimes: Regime[] } {
  const roundCount = autoRoundCount(cfg.players);
  const auctionRounds = new Set(autoAuctionRounds(cfg.players, roundCount));
  const regimes: Regime[] = [];
  const rounds: RoundPlan[] = [];
  for (let r = 1; r <= roundCount; r += 1) {
    const regime = pick(cfg.regimeWeights ?? REGIME_WEIGHTS, rng);
    regimes.push(regime);
    const spec = regimeSpec(regime, rng, `${cfg.seed}:r${r}`);
    rounds.push({ source: { kind: "fictional", spec }, briefing: "simulated", ...(auctionRounds.has(r) ? { auction: {} } : {}) });
  }
  return {
    plan: { name: `sim ${cfg.seed}`, preset: cfg.preset ?? "standard", ...(cfg.overrides ? { overrides: cfg.overrides } : {}), rounds },
    regimes,
  };
}

/**
 * Play one full session headless with bots, through the same engine
 * functions the server uses: registration, auctions with agents, round
 * resolution, scoring, and the surveillance monitors. Bots are independent,
 * so a flag on any fund that was not planted is a false flag.
 */
export function simulateSession(cfg: SimConfig): SessionMetrics {
  const rng = createRng(`sim:${cfg.seed}`);
  const format = cfg.format ?? "in_person";
  const mix = cfg.strategyMix ?? DEFAULT_STRATEGY_MIX;
  const accuracy = cfg.informedAccuracy ?? 0.65;

  const built = cfg.plan ? { plan: cfg.plan, regimes: cfg.plan.rounds.map(() => "planned" as const) } : regimePlan(cfg, rng);
  const plan: ResolvedPlan = resolvePlan(built.plan);
  const params = plan.params;
  const roundCount = plan.rounds.length;
  const windowFor = planWindowLoader(plan, (id) => {
    if (!cfg.loadEpisode) throw new Error(`episode ${id} needs a loader`);
    return cfg.loadEpisode(id);
  });
  const budget = params.surveillance.falseFlagBudget;
  const auctionCount = plan.rounds.filter((r) => r.auction).length;

  // Funds: teams of 2 to 5 or solo, tier and role drawn against the plan's mixes.
  const roles = rolesInPlay(cfg.players);
  const roleWeights = Object.fromEntries(roles.map((r) => [r, params.roleMix[r]])) as Record<Role, number>;
  const funds: SimFund[] = [];
  const registrations: NewEvent[] = [];
  const register = (role: Role, tier: Tier, members: number, strategy: SimFund["strategy"]) => {
    const fundId = `F${funds.length + 1}`;
    funds.push({ fundId, role, tier, members, strategy, visible: true });
    registrations.push({
      type: "fund.registered",
      fundId,
      role,
      tier,
      capital: logUniform(params.tierBandsUsd[tier], rng.next()),
      memberIds: Array.from({ length: members }, (_, i) => `${fundId}m${i + 1}`),
      visible: true,
    });
    return fundId;
  };

  // Planted colluders come out of the player count first.
  const plant = cfg.plant ?? {};
  const ringSize = plant.auctionRingSize ?? 3;
  const mirrorPairs: Array<[string, string]> = [];
  const copyPairs: Array<[string, string]> = [];
  const rings: string[][] = [];
  let left = cfg.players;
  for (let i = 0; i < (plant.mirrorPairs ?? 0) && left >= 2; i += 1, left -= 2) {
    mirrorPairs.push([register("macro", "mid", 1, "colluder"), register("macro", "mid", 1, "colluder")]);
  }
  for (let i = 0; i < (plant.copyPairs ?? 0) && left >= 2; i += 1, left -= 2) {
    const role = pick(roleWeights, rng);
    copyPairs.push([register(role, "mid", 1, "colluder"), register(role, "mid", 1, "colluder")]);
  }
  // Rings are large funds: a ring of small funds cannot move the stop-out.
  for (let i = 0; i < (plant.auctionRings ?? 0) && left >= ringSize; i += 1, left -= ringSize) {
    rings.push(Array.from({ length: ringSize }, () => register(pick(roleWeights, rng), "large", 1, "colluder")));
  }
  const colluders = new Set([...mirrorPairs.flat(), ...copyPairs.flat(), ...rings.flat()]);

  while (left > 0) {
    const size = left >= 2 && rng.next() < (cfg.teamShare ?? 0.6) ? Math.min(left, 2 + Math.floor(rng.next() * 4)) : 1;
    left -= size;
    register(pick(roleWeights, rng), pick(params.tierMix, rng), size, pick(mix, rng));
  }
  const humanFunds = funds.length;
  const houseCount = params.houseFunds === "auto" ? houseFundCount(humanFunds, cfg.players) : params.houseFunds;
  for (const [i, h] of assignHouseFunds(houseCount, roles, rng).entries()) {
    const fundId = `H${i + 1}`;
    funds.push({ fundId, role: h.role, tier: "mid", members: 1, strategy: `house:${h.strategy}`, visible: false });
    registrations.push({ type: "fund.registered", fundId, role: h.role, tier: "mid", capital: 100e6, memberIds: [`${fundId}m1`], visible: false });
  }

  let seq = 0;
  const ev = (e: NewEvent): SessionEvent => ({ ...e, seq: ++seq, at: seq * 1000 }) as SessionEvent;
  let state: SessionState = emptySession();
  state = reduce(state, ev({ type: "session.created", seed: cfg.seed, rounds: roundCount, format, plan }));
  for (const e of registrations) state = reduce(state, ev(e));

  const humanCapital = registrations.reduce((s, e) => s + (e.type === "fund.registered" && e.visible ? e.capital : 0), 0);
  const fundById = new Map(funds.map((f) => [f.fundId, f]));
  const auctions: AuctionStat[] = [];
  const flags: Flag[] = [];
  const vectorsByRound: RiskVector[][] = [];
  const submissionsByRound: Submission[][] = [];
  const auctionInputs: SessionMetrics["monitorInputs"]["auctions"] = [];
  let lastChangeBp = 0;
  const moves: number[] = [];
  const roundDtYears: number[] = [];

  for (let r = 1; r <= roundCount; r += 1) {
    const prelim = windowFor(sourceKey(plan.rounds[r - 1]!, r), 0);
    const start = windowStart(prelim);
    const agentState: AgentMarketState = {
      tenYearChangeBp: lastChangeBp,
      tenYearVsAverageBp: 0,
      slope2s10sBp: (start.curve["10y"] - start.curve["2y"]) / BP,
      vix: start.vix,
      dollarChangePct: 0,
      tags: [],
    };
    state = reduce(state, ev(plannedRoundOpening(plan, r, { offsetBp: 0, humanCapital, agentState })));
    const open = state.open!;
    const window: MarketWindow = windowFor(open.episodeId, open.offsetBp);
    const moveBp = (windowEnd(window).curve["10y"] - windowStart(window).curve["10y"]) / BP;
    const truth: 1 | -1 = moveBp >= 0 ? 1 : -1;

    // Auction: every human fund decides whether and how to bid; rings bid together.
    if (open.auction) {
      const wi = whenIssuedFor(window);
      const largeFunds = funds.filter((f) => f.visible && state.funds[f.fundId]!.fund.tier === "large").length;
      const ringYield = rings.map(() => wi + (Math.round(rng.uniform(2.2, 3.5) * 10) / 10) * BP);
      const humanBids: Array<{ fundId: string; yield: number; size: number }> = [];
      for (const f of funds) {
        if (!f.visible) continue;
        const rec = state.funds[f.fundId]!;
        const sleeves = Object.values(rec.sleeves);
        const capital = sleeves.reduce((s, x) => s + x.capital, 0);
        const ctx = { role: f.role, tier: rec.fund.tier, capital, holdings: weightedHoldings(sleeves), curve: start.curve, whenIssued: wi, offering: open.auction.offering, largeFunds };
        const ring = rings.findIndex((g) => g.includes(f.fundId));
        let bid: PlayerAuctionBid | null;
        if (ring >= 0) {
          const size = Math.floor(Math.min(maxFeasibleAward(ctx, 0.3 * capital), 0.1 * open.auction.offering) / 1e5) * 1e5;
          bid = size > 0 ? { fundId: f.fundId, mode: "competitive", bids: [{ yield: ringYield[ring]!, size }] } : null;
        } else {
          bid = botAuctionBid(f.fundId, rec.fund.tier, ctx, rng);
        }
        if (!bid) continue;
        open.auction.bids[f.fundId] = bid;
        if (bid.mode === "competitive") for (const b of bid.bids) humanBids.push({ fundId: f.fundId, yield: b.yield, size: b.size });
      }
      const cleared = clearRoundAuction(state, window);
      const playerTender = Object.values(open.auction.bids).reduce((s, b) => s + (b.mode === "noncompetitive" ? b.size : b.bids.reduce((x, y) => x + y.size, 0)), 0);
      const playerAwarded = Object.values(cleared.playerAwards).reduce((s, x) => s + x, 0);
      auctions.push({
        round: r,
        bidToCover: cleared.result.bidToCover,
        tailBp: cleared.result.tailBp,
        playerShare: playerAwarded / open.auction.offering,
        agentOnlyCover: (cleared.result.bidToCover * cleared.result.accepted - playerTender) / open.auction.offering,
      });
      auctionInputs.push({ round: r, whenIssued: wi, offering: open.auction.offering, bids: humanBids });
      // One auction alone is informative only while the crowd is small.
      if (new Set(humanBids.map((b) => b.fundId)).size <= AUCTION_CLUSTER_MAX_BIDDERS) {
        flags.push(...detectAuctionClusters(r, humanBids, wi, { ...params.surveillance.auction, alpha: budget / (2 * Math.max(1, auctionCount)) }));
      }
      state = reduce(state, ev(cleared));
    }

    // Allocations, forecasts, and what the monitors see.
    const live = state.open!;
    const vectors: RiskVector[] = [];
    const submissions: Submission[] = [];
    // Mirror colluders: one takes a large book across instruments, the other its negative.
    const mirrorBook = new Map<string, SleeveWeights>();
    for (const [a, b] of mirrorPairs) {
      // Bond-only, so the book can use repo and sit near the limits.
      const book = fixedTiltTarget("macro", rng.next() < 0.5 ? -1 : 1, 100e6, start.curve, rng, false, { ...styleNoise("macro", rng), equityFutures: 0 });
      const neg = { ...book };
      for (const k of Object.keys(neg) as (keyof SleeveWeights)[]) neg[k] = -book[k];
      mirrorBook.set(a, book);
      mirrorBook.set(b, neg);
    }
    const copied = new Map(copyPairs.map(([leader, follower]) => [follower, leader]));
    const atMs = new Map<string, number>();

    for (const f of funds) {
      const rec = state.funds[f.fundId]!;
      const sleeves = Object.values(rec.sleeves);
      const view: BotView = {
        role: rec.fund.role,
        curve: start.curve,
        lastTenYearChangeBp: lastChangeBp,
        dtYears: window.dtYears,
        signal: rng.next() < accuracy ? truth : (-truth as 1 | -1),
        rng,
        stress: stressMultiplier(windowStart(window).vix),
      };
      const leader = copied.get(f.fundId);
      const allocations: Record<string, SleeveWeights> = {};
      for (const s of sleeves) {
        if (f.strategy.startsWith("house:")) {
          allocations[s.memberId] = houseFundTarget({
            role: rec.fund.role,
            strategy: f.strategy.slice(6) as HouseStrategy,
            tenYearChangeBp: lastChangeBp,
            slope2s10sBp: agentState.slope2s10sBp,
            curve: start.curve,
            capital: s.capital,
            rng,
          });
        } else if (mirrorBook.has(f.fundId)) {
          allocations[s.memberId] = { ...mirrorBook.get(f.fundId)! };
        } else if (leader) {
          allocations[s.memberId] = { ...Object.values(live.allocations[leader]!)[0]! };
        } else {
          const strategy = f.strategy === "colluder" ? "random" : (f.strategy as Strategy);
          allocations[s.memberId] = botTarget(strategy, view, s.capital, 0.1 * rng.normal());
        }
      }
      live.allocations[f.fundId] = allocations;
      if (!f.visible) continue;
      const forecaster: Strategy = f.strategy === "colluder" ? "passive" : (f.strategy as Strategy);
      live.forecasts[f.fundId] = botForecast(forecaster, view);
      const held = sleeves.map((s) => ({ capital: s.capital, weights: allocations[s.memberId]! }));
      const v = riskVector(f.fundId, r, rec.fund.role, held, start.curve);
      vectors.push(v);
      const bench = riskVector(f.fundId, r, rec.fund.role, sleeves.map((s) => ({ capital: s.capital, weights: benchmarkWeights(rec.fund.role) })), start.curve);
      const t = leader ? atMs.get(leader)! + rng.uniform(2000, 8000) : submissionTimeMs(params.timersSeconds.trading, rng);
      atMs.set(f.fundId, t);
      submissions.push({ fundId: f.fundId, round: r, atMs: t, x: v.x.map((x, i) => x - bench.x[i]!) });
    }
    vectorsByRound.push(vectors);
    submissionsByRound.push(submissions);
    live.locked = true;
    state = reduce(state, ev(resolveLockedRound(state, window)));
    lastChangeBp = moveBp;
    moves.push(moveBp);
    roundDtYears.push(window.dtYears);
  }

  flags.push(...detectMirrorPairs(vectorsByRound, { ...params.surveillance.mirror, alpha: budget }));
  if (auctionInputs.length >= 2) {
    const rings = detectAuctionRings(auctionInputs, { ...params.surveillance.auction, clusterBp: 0.1, fundsMin: 2, alpha: budget / 2 });
    // A ring already flagged in a single auction is not flagged twice.
    flags.push(...rings.filter((g) => !flags.some((f) => f.monitor === "auctionCluster" && g.subjects.every((s) => f.subjects.includes(s)))));
  }
  flags.push(...detectCopyTiming(submissionsByRound, format, params.surveillance.copy, budget));

  const isPlanted = (f: Flag) => f.subjects.some((s) => colluders.has(s));
  const caught = (kind: PlantedResult["kind"], group: readonly string[]) =>
    flags.some((f) => f.monitor === kind && group.filter((g) => f.subjects.includes(g)).length >= 2);
  const planted: PlantedResult[] = [
    ...mirrorPairs.map((g) => ({ kind: "mirrorPair" as const, subjects: [...g], detected: caught("mirrorPair", g) })),
    ...copyPairs.map((g) => ({ kind: "copyTiming" as const, subjects: [...g], detected: caught("copyTiming", g) })),
    ...rings.map((g) => ({ kind: "auctionCluster" as const, subjects: [...g], detected: caught("auctionCluster", g) })),
  ];

  const scores = scoresFromState(state).filter((s) => s.visible);
  const order = [...scores].sort((a, b) => b.total - a.total);
  const n = order.length;
  const percentile: Record<string, number> = {};
  const total: Record<string, number> = {};
  for (const [i, s] of order.entries()) {
    percentile[s.id] = n > 1 ? 1 - i / (n - 1) : 1;
    total[s.id] = s.total;
  }

  let marginShortfalls = 0, blowUps = 0, drawdownStops = 0, fundRounds = 0;
  const perFund: Record<string, FundStats> = {};
  for (const entries of state.history) {
    for (const e of entries) {
      const f = fundById.get(e.id);
      if (!f?.visible) continue;
      fundRounds += 1;
      marginShortfalls += e.penalties.marginShortfalls;
      blowUps += e.penalties.blowUps;
      drawdownStops += e.penalties.drawdownStops;
      const p = (perFund[e.id] ??= { drawdownStops: 0, marginShortfalls: 0, blowUps: 0, memberRounds: 0, finalIndex: 1 });
      p.drawdownStops += e.penalties.drawdownStops;
      p.marginShortfalls += e.penalties.marginShortfalls;
      p.blowUps += e.penalties.blowUps;
      p.memberRounds += f.members;
    }
  }
  for (const [id, p] of Object.entries(perFund)) p.finalIndex = state.funds[id]!.fund.index;
  const perRound = state.history.map((entries, i) => {
    const visible = entries.filter((e) => fundById.get(e.id)?.visible);
    const members = visible.reduce((s, e) => s + fundById.get(e.id)!.members, 0);
    return {
      round: i + 1,
      drawdownStopShare: visible.reduce((s, e) => s + e.penalties.drawdownStops, 0) / Math.max(1, members),
      marginShortfallShare: visible.reduce((s, e) => s + e.penalties.marginShortfalls, 0) / Math.max(1, visible.length),
      blowUpShare: visible.reduce((s, e) => s + e.penalties.blowUps, 0) / Math.max(1, visible.length),
      tenYearMoveBp: moves[i] ?? 0,
    };
  });

  return {
    players: cfg.players,
    rounds: roundCount,
    funds,
    percentile,
    total,
    auctions,
    falseFlags: flags.filter((f) => !isPlanted(f)),
    planted,
    fundRounds,
    marginShortfalls,
    blowUps,
    drawdownStops,
    regimes: built.regimes,
    perFund,
    perRound,
    scoringHistory: state.history,
    roundDtYears,
    monitorInputs: { vectorsByRound, submissionsByRound, auctions: auctionInputs, colluders: [...colluders] },
  };
}

function weightedHoldings(sleeves: ReadonlyArray<{ capital: number; weights: SleeveWeights }>): SleeveWeights {
  const K = sleeves.reduce((s, x) => s + x.capital, 0);
  const out: SleeveWeights = { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 };
  for (const s of sleeves) for (const k of Object.keys(out) as (keyof SleeveWeights)[]) out[k] += (s.weights[k] * s.capital) / K;
  return out;
}
