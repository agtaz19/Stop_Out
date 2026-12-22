import { createRng } from "../core/rng.ts";
import { BP } from "../core/units.ts";
import type { AgentMarketState } from "../agents/auctionAgents.ts";
import { AUCTION_RULES, type AuctionRules, offeringSize } from "../auctions/roundAuction.ts";
import { type EpisodeFile, type MarketWindow, windowFromEpisode } from "../market/window.ts";
import type { Role } from "../roles/mandates.ts";
import { TIER_BANDS, type Tier } from "../risk/limits.ts";
import { DEFAULT_PARAMS, type EngineParams } from "../round/resolveFund.ts";
import { type MarketRow, type SyntheticSpec, syntheticWindow, validateSyntheticSpec, windowFromTable } from "./synthetic.ts";

// --- Session size -------------------------------------------------------------

export const SESSION_LIMITS = { minPlayers: 5, maxPlayers: 1000, teamSize: [2, 5] as const };

export function checkSessionSize(players: number): string[] {
  if (!Number.isInteger(players)) return ["the player count must be a whole number"];
  if (players < SESSION_LIMITS.minPlayers) return [`a session needs at least ${SESSION_LIMITS.minPlayers} players`];
  if (players > SESSION_LIMITS.maxPlayers) return [`a session holds at most ${SESSION_LIMITS.maxPlayers} players`];
  return [];
}

/** Default round count: 6 under 13 players, else 8. */
export const autoRoundCount = (players: number): number => (players < 13 ? 6 : 8);

/** Default auction rounds: two under 13 players (rounds 2 and 4), else three (rounds 2, 4, and 7 of 8). */
export function autoAuctionRounds(players: number, rounds: number): number[] {
  const picks = players < 13 ? [2, 4] : [2, 4, 7];
  return picks.map((r) => Math.min(r, rounds)).filter((r, i, a) => a.indexOf(r) === i);
}

/** Leaderboard after rounds 3 and 6 of 8, or 2 and 4 of 6; always at the end. */
export const autoLeaderboardRounds = (rounds: number): number[] =>
  rounds >= 8 ? [3, 6] : rounds >= 6 ? [2, 4] : [Math.ceil(rounds / 2)];

// --- Parameters ---------------------------------------------------------------

export interface SurveillanceParams {
  mirror: { cosineMax: number; limitUseMin: number; roundsMin: number };
  auction: { clusterBp: number; aboveWiBp: number; fundsMin: number };
  copy: Record<"in_person" | "remote", { secondsMax: number; cosineMin: number; roundsMin: number; normMin: number; sizeTolerance: number }>;
  /**
   * Expected false flags per monitor per session. Each pairwise monitor
   * flags only matches too consistent to be chance at this budget, so the
   * queue stays short at any session size (see surveillance/scaling.ts).
   */
  falseFlagBudget: number;
}

/** Everything a facilitator may set for a session. What is not here is locked (see LOCKED_RULES). */
export interface SessionParams {
  format: "in_person" | "remote" | "hybrid";
  tierMix: Record<Tier, number>;
  tierBandsUsd: Record<Tier, [number, number]>;
  roleMix: Record<Role, number>;
  /** Hidden house funds: "auto" adds them until there are 8 funds under 41 players, else 3. */
  houseFunds: "auto" | number;
  leaderboardAfterRounds: "auto" | number[];
  timersSeconds: {
    briefing: number;
    privateForecast: number;
    huddle: number;
    auctionBidding: number;
    trading: number;
    forecast: number;
    debrief: number;
  };
  costs: EngineParams;
  auction: AuctionRules;
  surveillance: SurveillanceParams;
}

/**
 * Rules no plan can change, so scores stay comparable across sessions and
 * the prep kit's worked examples stay true. Shown to the facilitator.
 */
export const LOCKED_RULES: readonly string[] = [
  "Score weights (500 round points, 300 risk-adjusted, 200 forecast) and every penalty",
  "Drawdown stop (4 tau of active return), blow-up (35% of total return), and relaunch at 25% of starting capital",
  "Initial margin (8% on S&P futures, 2% per steepener leg) and the margin-call rules (repo haircuts may be set within bounds)",
  "Role mandates and risk budgets (tau)",
  "Team size of 2 to 5, solo entry, and 5 to 1,000 players",
];

export const DEFAULT_SESSION_PARAMS: SessionParams = {
  format: "in_person",
  tierMix: { small: 0.4, mid: 0.4, large: 0.2 },
  tierBandsUsd: {
    small: [TIER_BANDS.small[0], TIER_BANDS.small[1]],
    mid: [TIER_BANDS.mid[0], TIER_BANDS.mid[1]],
    large: [TIER_BANDS.large[0], TIER_BANDS.large[1]],
  },
  roleMix: { macro: 0.3, bank: 0.2, pension: 0.2, balanced: 0.3 },
  houseFunds: "auto",
  leaderboardAfterRounds: "auto",
  timersSeconds: { briefing: 45, privateForecast: 15, huddle: 60, auctionBidding: 60, trading: 120, forecast: 30, debrief: 90 },
  costs: {
    ...DEFAULT_PARAMS,
    repoSpreadBp: { ...DEFAULT_PARAMS.repoSpreadBp },
    halfSpreadBp: { ...DEFAULT_PARAMS.halfSpreadBp },
    repoHaircut: { ...DEFAULT_PARAMS.repoHaircut },
  },
  auction: { ...AUCTION_RULES },
  surveillance: {
    mirror: { cosineMax: -0.8, limitUseMin: 0.7, roundsMin: 3 },
    auction: { clusterBp: 0.5, aboveWiBp: 2, fundsMin: 3 },
    // Calibrated in phase 3 (docs/CALIBRATION.md) on active risk, the position minus the benchmark.
    copy: {
      in_person: { secondsMax: 10, cosineMin: 0.99, roundsMin: 3, normMin: 0.06, sizeTolerance: 0.05 },
      remote: { secondsMax: 20, cosineMin: 0.99, roundsMin: 2, normMin: 0.06, sizeTolerance: 0.05 },
    },
    falseFlagBudget: 0.1,
  },
};

type DeepPartial<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;
export type ParamOverrides = DeepPartial<SessionParams>;

export type PresetId = "standard" | "calm" | "stress" | "auction-focus" | "teaching";

/** In-game presets: named starting points the facilitator can then adjust. */
export const PRESETS: Readonly<Record<PresetId, { label: string; description: string; overrides: ParamOverrides }>> = {
  standard: { label: "Standard", description: "The calibrated defaults.", overrides: {} },
  calm: {
    label: "Calm market",
    description: "Tighter spreads, deeper liquidity, and well-covered auctions.",
    overrides: {
      costs: { etaBp: 6, liquidityUsd: 3e9, halfSpreadBp: { w2: 0.4, w10: 1.1, w30: 2.2, equityFutures: 0.4, steepener: 0.75 } },
      auction: { agentDemandScale: 1.15, tailImpactKappa: 0.4 },
    },
  },
  stress: {
    label: "Stress",
    description: "Wider spreads, thin liquidity, costlier forced sales, and weaker auction demand.",
    overrides: {
      costs: { etaBp: 15, liquidityUsd: 1.2e9, forcedSaleMultiple: 4, halfSpreadBp: { w2: 0.8, w10: 2.25, w30: 4.5, equityFutures: 0.75, steepener: 1.5 } },
      auction: { agentDemandScale: 0.85, tailImpactKappa: 0.7 },
    },
  },
  "auction-focus": {
    label: "Auction focus",
    description: "Larger offerings and thinner agent demand, so player bids decide more of each auction.",
    overrides: { auction: { offeringShareOfAum: 0.3, agentDemandScale: 0.8 }, timersSeconds: { auctionBidding: 90 } },
  },
  teaching: {
    label: "Teaching",
    description: "Lower costs, longer timers, and a leaderboard every two rounds.",
    overrides: {
      costs: { etaBp: 5 },
      timersSeconds: { briefing: 75, huddle: 90, auctionBidding: 90, trading: 180, debrief: 150 },
      leaderboardAfterRounds: [2, 4, 6],
    },
  },
};

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

function deepMerge<T>(base: T, over: unknown): T {
  if (!isObject(over) || !isObject(base)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) if (v !== undefined) out[k] = deepMerge(out[k], v);
  return out as T;
}

// --- Rounds -------------------------------------------------------------------

export type MarketSource =
  /** A curated episode with a written briefing pack. */
  | { kind: "preset"; episodeId: string }
  /** Real dates chosen by the facilitator; built by the data pipeline like a preset. */
  | { kind: "historical"; start: string; end: string }
  /** A market path generated from the facilitator's inputs. */
  | { kind: "fictional"; spec: SyntheticSpec }
  /** A market path uploaded as a table (the server parses the CSV). */
  | { kind: "table"; rows: MarketRow[] };

export interface RoundPlan {
  source: MarketSource;
  /** Hide the level with a random yield offset. Default: on for real data, off for fictional data. */
  blind?: boolean;
  /** Tags that schedule agent biases (tariff, flight-to-quality, quarter-end, ...). */
  tags?: string[];
  /** Present in an auction round. */
  auction?: { offeringUsd?: number; agentDemandScale?: number; tailImpactKappa?: number };
  /** Force a deposit run on every bank this round. */
  bankRunCertain?: boolean;
  /** Facilitator-written briefing. Rounds without one show the analyst panel only. */
  briefing?: string;
  /** Facilitator-written debrief note for the shared monitor (what moved the market and why). */
  debrief?: string;
  /** This round's trading-cost overrides. */
  costs?: DeepPartial<EngineParams>;
}

export interface SessionPlan {
  name: string;
  preset: PresetId;
  overrides?: ParamOverrides;
  rounds: RoundPlan[];
}

/** A plan with every parameter filled in. It is written into the session's first event, so replay is exact. */
export interface ResolvedPlan {
  name: string;
  preset: PresetId;
  params: SessionParams;
  rounds: RoundPlan[];
}

export function resolvePlan(plan: SessionPlan): ResolvedPlan {
  const withPreset = deepMerge(DEFAULT_SESSION_PARAMS, PRESETS[plan.preset].overrides);
  return { name: plan.name, preset: plan.preset, params: deepMerge(withPreset, plan.overrides ?? {}), rounds: plan.rounds };
}

/** A standard plan from curated episodes, shuffled by the seed, with the default auction rounds. */
export function standardPlan(name: string, episodeIds: readonly string[], players: number, seed: string, preset: PresetId = "standard"): SessionPlan {
  const rounds = autoRoundCount(players);
  if (episodeIds.length < rounds) throw new Error(`need ${rounds} episodes, got ${episodeIds.length}`);
  const rng = createRng(`${seed}:episode-order`);
  const order = [...episodeIds];
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng.next() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const auctions = new Set(autoAuctionRounds(players, rounds));
  return {
    name,
    preset,
    rounds: order.slice(0, rounds).map((episodeId, i) => (auctions.has(i + 1) ? { source: { kind: "preset", episodeId }, auction: {} } : { source: { kind: "preset", episodeId } })),
  };
}

export const roundCosts = (plan: ResolvedPlan, round: number): EngineParams => deepMerge(plan.params.costs, plan.rounds[round - 1]?.costs ?? {});

export function roundAuctionRules(plan: ResolvedPlan, round: number): AuctionRules {
  const a = plan.rounds[round - 1]?.auction ?? {};
  return {
    ...plan.params.auction,
    ...(a.agentDemandScale !== undefined ? { agentDemandScale: a.agentDemandScale } : {}),
    ...(a.tailImpactKappa !== undefined ? { tailImpactKappa: a.tailImpactKappa } : {}),
  };
}

export const isBlinded = (r: RoundPlan): boolean => r.blind ?? (r.source.kind === "preset" || r.source.kind === "historical");

/** The key a round's market is logged under (the `episodeId` of round.opened). */
export function sourceKey(r: RoundPlan, round: number): string {
  const s = r.source;
  switch (s.kind) {
    case "preset":
      return s.episodeId;
    case "historical":
      return `historical:${s.start}:${s.end}`;
    case "fictional":
      return `fictional:round-${round}`;
    case "table":
      return `table:round-${round}`;
  }
}

const shiftWindow = (w: MarketWindow, offsetBp: number): MarketWindow =>
  offsetBp === 0
    ? w
    : { ...w, days: w.days.map((d) => ({ ...d, curve: Object.fromEntries(Object.entries(d.curve).map(([k, y]) => [k, y + offsetBp * BP])) as typeof d.curve })) };

/**
 * The market loader for a planned session, for the server and for replay.
 * Real data (preset and historical rounds) comes from built episode files;
 * fictional and uploaded rounds are rebuilt from the plan itself.
 */
export function planWindowLoader(
  plan: ResolvedPlan,
  loadEpisode: (key: string) => EpisodeFile,
): (episodeId: string, offsetBp: number) => MarketWindow {
  return (key, offsetBp) => {
    const m = /^(fictional|table):round-(\d+)$/.exec(key);
    if (!m) return windowFromEpisode(loadEpisode(key), offsetBp);
    const r = plan.rounds[Number(m[2]) - 1];
    if (!r) throw new Error(`${key}: no such round in the plan`);
    if (r.source.kind === "fictional") return shiftWindow(syntheticWindow(key, r.source.spec), offsetBp);
    if (r.source.kind === "table") return shiftWindow(windowFromTable(key, r.source.rows), offsetBp);
    throw new Error(`${key}: the plan's round ${m[2]} is not ${m[1]}`);
  };
}

/** The round.opened event for a planned round. The server supplies the offset draw and agent state. */
export function plannedRoundOpening(
  plan: ResolvedPlan,
  round: number,
  inputs: { offsetBp: number; humanCapital: number; agentState: AgentMarketState },
) {
  const r = plan.rounds[round - 1];
  if (!r) throw new Error(`round ${round} is not in the plan`);
  const rules = roundAuctionRules(plan, round);
  return {
    type: "round.opened" as const,
    round,
    episodeId: sourceKey(r, round),
    offsetBp: isBlinded(r) ? inputs.offsetBp : 0,
    finalRound: round === plan.rounds.length,
    runCertain: r.bankRunCertain ?? false,
    ...(r.auction ? { auction: { offering: r.auction.offeringUsd ?? offeringSize(inputs.humanCapital, rules), agentState: inputs.agentState } } : {}),
  };
}

// --- Validation ---------------------------------------------------------------

type Bound = readonly [path: string, min: number, max: number];

/** Every parameter a plan may set, with its allowed range; values outside are errors. */
export const PARAM_BOUNDS: readonly Bound[] = [
  ["costs.etaBp", 0, 40],
  ["costs.liquidityUsd", 2e8, 5e10],
  ["costs.forcedSaleMultiple", 1, 5],
  ...(["w2", "w10", "w30", "equityFutures", "steepener"] as const).map((k): Bound => [`costs.halfSpreadBp.${k}`, 0, 10]),
  ...(["small", "mid", "large"] as const).map((k): Bound => [`costs.repoSpreadBp.${k}`, 0, 300]),
  ...(["w2", "w10", "w30"] as const).map((k): Bound => [`costs.repoHaircut.${k}`, 0, 0.2]),
  ["auction.offeringShareOfAum", 0.05, 0.5],
  ["auction.offeringMinUsd", 1e8, 1e11],
  ["auction.awardCap", 0.2, 0.5],
  ["auction.dealerObligationBp", 1, 10],
  ["auction.nonCompetitiveMaxUsd", 0, 10e6],
  ["auction.nonCompetitiveShareMax", 0.05, 0.5],
  ["auction.maxCompetitiveBids", 1, 3],
  ["auction.tailImpactKappa", 0, 1],
  ["auction.agentDemandScale", 0.5, 2],
  ["auction.demandToneSigma", 0, 0.6],
  ["auction.toneSpreadBp", 0, 3],
  ["auction.houseDealers", 3, 3],
  ...(["briefing", "privateForecast", "huddle", "auctionBidding", "trading", "forecast", "debrief"] as const).map(
    (k): Bound => [`timersSeconds.${k}`, 10, 600],
  ),
  ["surveillance.mirror.cosineMax", -1, -0.5],
  ["surveillance.mirror.limitUseMin", 0.3, 1],
  ["surveillance.mirror.roundsMin", 2, 8],
  ["surveillance.auction.clusterBp", 0.1, 2],
  ["surveillance.auction.aboveWiBp", 0.5, 10],
  ["surveillance.auction.fundsMin", 3, 50],
  ...(["in_person", "remote"] as const).flatMap((f): Bound[] => [
    [`surveillance.copy.${f}.secondsMax`, 5, 120],
    [`surveillance.copy.${f}.cosineMin`, 0.8, 1],
    [`surveillance.copy.${f}.roundsMin`, 2, 8],
    [`surveillance.copy.${f}.normMin`, 0, 1],
    [`surveillance.copy.${f}.sizeTolerance`, 0.01, 1],
  ]),
  ["surveillance.falseFlagBudget", 0.01, 1],
];

const at = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((x, k) => (isObject(x) ? x[k] : undefined), o);
const DAY = 86400000;
const parseDate = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : Number.NaN);

export interface PlanContext {
  /** Curated episodes the data pipeline has built. */
  episodeIds: readonly string[];
  /** Practice windows players backtest on; no game round may overlap them. */
  reservedWindows: ReadonlyArray<{ id: string; start: string; end: string }>;
}

export interface PlanCheck {
  /** Block the session until fixed. */
  errors: string[];
  /** Shown to the facilitator, who may proceed. */
  warnings: string[];
}

/**
 * Check a plan before the event. Errors block it; warnings flag choices that
 * are allowed but change the game's balance or realism. Fictional and
 * uploaded windows are also checked for realism.
 */
export function validatePlan(plan: SessionPlan, ctx: PlanContext): PlanCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!(plan.preset in PRESETS)) errors.push(`unknown preset ${plan.preset}`);
  const p = resolvePlan(plan.preset in PRESETS ? plan : { ...plan, preset: "standard" }).params;

  for (const [path, min, max] of PARAM_BOUNDS) {
    const v = at(p, path);
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) errors.push(`${path} must be between ${min} and ${max}`);
  }
  const sumsToOne = (name: string, m: Record<string, number>) => {
    const vals = Object.values(m);
    if (vals.some((x) => !(x >= 0)) || Math.abs(vals.reduce((s, x) => s + x, 0) - 1) > 1e-9) errors.push(`${name} shares must be non-negative and add to 100%`);
  };
  sumsToOne("tier mix", p.tierMix);
  sumsToOne("role mix", p.roleMix);
  const b = p.tierBandsUsd;
  if (!(b.small[0] >= 1e6 && b.small[0] < b.small[1] && b.small[1] < b.mid[0] && b.mid[0] < b.mid[1] && b.mid[1] < b.large[0] && b.large[0] < b.large[1] && b.large[1] <= 1e10)) {
    errors.push("fund size bands must be increasing, non-overlapping, from $1M to $10B");
  }
  if (p.houseFunds !== "auto" && !(Number.isInteger(p.houseFunds) && p.houseFunds >= 0 && p.houseFunds <= 20)) errors.push("house funds must be auto or 0 to 20");

  const n = plan.rounds.length;
  if (n < 3 || n > 12) errors.push("a session has 3 to 12 rounds");
  if (p.leaderboardAfterRounds !== "auto" && p.leaderboardAfterRounds.some((r) => !Number.isInteger(r) || r < 1 || r >= n)) {
    errors.push("leaderboard rounds must fall before the last round (it is always shown at the end)");
  }

  for (const [i, r] of plan.rounds.entries()) {
    const label = `round ${i + 1}`;
    const s = r.source;
    if (s.kind === "preset" && !ctx.episodeIds.includes(s.episodeId)) errors.push(`${label}: episode ${s.episodeId} is not built`);
    if (s.kind === "historical") {
      const t0 = parseDate(s.start);
      const t1 = parseDate(s.end);
      if (Number.isNaN(t0) || Number.isNaN(t1)) errors.push(`${label}: dates must be YYYY-MM-DD`);
      else {
        const days = (t1 - t0) / DAY;
        if (days < 28 || days > 275) errors.push(`${label}: a window runs four weeks to nine months`);
        for (const w of ctx.reservedWindows) {
          if (t0 <= parseDate(w.end) && parseDate(w.start) <= t1) errors.push(`${label}: overlaps the practice window ${w.id}, which players backtest on`);
        }
      }
    }
    if (s.kind === "fictional") for (const e of validateSyntheticSpec(s.spec)) errors.push(`${label}: ${e}`);
    if (s.kind === "table" && s.rows.length < 2) errors.push(`${label}: an uploaded path needs at least two rows`);
    if (r.blind === false && (s.kind === "preset" || s.kind === "historical")) warnings.push(`${label}: real data shown unblinded; players may recognize the episode`);
    if (s.kind !== "preset" && !r.briefing) warnings.push(`${label}: no briefing written; players see the analyst panel only`);
    if (r.auction) {
      const scale = r.auction.agentDemandScale ?? p.auction.agentDemandScale;
      if (!(scale >= 0.5 && scale <= 2)) errors.push(`${label}: agent demand scale must be 0.5 to 2`);
      else if (scale < 0.8) warnings.push(`${label}: thin agent demand; expect large tails`);
      const k = r.auction.tailImpactKappa;
      if (k !== undefined && !(k >= 0 && k <= 1)) errors.push(`${label}: tail impact must be 0 to 1`);
      if (r.auction.offeringUsd !== undefined && !(r.auction.offeringUsd >= 1e8 && r.auction.offeringUsd <= 1e11)) errors.push(`${label}: offering must be $100M to $100B`);
    }
  }
  if (!plan.rounds.some((r) => r.auction)) warnings.push("no auction rounds");
  if (p.auction.agentDemandScale < 0.8) warnings.push("thin agent demand in every auction; expect large tails");
  if (plan.overrides && Object.keys(plan.overrides).length > 0) warnings.push("custom parameters: game balance is calibrated only for the presets");
  return { errors, warnings };
}
