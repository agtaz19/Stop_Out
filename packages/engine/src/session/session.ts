import { createRng } from "../core/rng.ts";
import type { AgentMarketState } from "../agents/auctionAgents.ts";
import type { AuctionResult } from "../auctions/clear.ts";
import {
  AUCTION_RULES,
  applyTailImpact,
  type Award,
  awardedSleeve,
  type PlayerAuctionBid,
  proRataAssignment,
  runRoundAuction,
} from "../auctions/roundAuction.ts";
import { type MarketWindow, windowEnd, windowStart } from "../market/window.ts";
import type { SleeveWeights } from "../pricing/instruments.ts";
import type { HtmLot } from "../roles/bankBook.ts";
import type { Role } from "../roles/mandates.ts";
import type { Tier } from "../risk/limits.ts";
import { resolveBankRound } from "../round/resolveBank.ts";
import { type FundRoundResult, type FundState, NO_POSITIONS, resolveFundRound, type SleeveState } from "../round/resolveFund.ts";
import type { PenaltyCounts } from "../scoring/fundScore.ts";
import { intervalScore } from "../scoring/intervalScore.ts";
import { type EntrantScore, type RoundEntry, scoreSession } from "../scoring/session.ts";
import { type ResolvedPlan, roundAuctionRules, roundCosts } from "../scenario/plan.ts";
import type { Flag } from "../surveillance/monitors.ts";

// --- Events -----------------------------------------------------------------

interface Base {
  /** Position in the log, from 1. */
  seq: number;
  /** Server time in milliseconds. */
  at: number;
}

export type SessionEvent = Base &
  (
    | {
        type: "session.created";
        seed: string;
        rounds: number;
        format: "in_person" | "remote" | "hybrid";
        /** The facilitator's resolved plan; without one, the defaults apply. */
        plan?: ResolvedPlan;
      }
    | { type: "fund.registered"; fundId: string; role: Role; tier: Tier; capital: number; memberIds: string[]; visible: boolean }
    | {
        type: "round.opened";
        round: number;
        episodeId: string;
        offsetBp: number;
        finalRound: boolean;
        runCertain: boolean;
        /** Present in auction rounds: the offering and the market state the agents bid on. */
        auction?: { offering: number; agentState: AgentMarketState };
      }
    | { type: "auction.bid.submitted"; round: number; bid: PlayerAuctionBid }
    | {
        type: "auction.cleared";
        round: number;
        whenIssued: number;
        /** Price of every award, as a yield: the stop-out, or WI if non-competitive bids took the whole offering. */
        stopOut: number;
        /** The full clearing, agent awards included, for the facilitator's export. */
        result: AuctionResult;
        playerAwards: Record<string, number>;
        tailImpactBp: number;
      }
    | { type: "auction.assigned"; round: number; fundId: string; byMember: Record<string, number> }
    | { type: "capital.moved"; round: number; fundId: string; moves: CapitalMove[] }
    /** A member who missed two rounds in a row: their whole share goes to the desk head, outside the 20% budget. */
    | { type: "capital.returned"; round: number; fundId: string; from: string; to: string }
    | { type: "allocation.submitted"; round: number; fundId: string; memberId: string; weights: SleeveWeights }
    | { type: "bank.tagged"; round: number; fundId: string; tag: "afs" | "htm" }
    | { type: "forecast.submitted"; round: number; fundId: string; memberId: string | null; lower: number; upper: number }
    | { type: "round.locked"; round: number }
    | { type: "round.resolved"; round: number; results: Record<string, ResolvedFund> }
    | { type: "flag.raised"; round: number; flag: Flag }
    | { type: "sanction.applied"; fundIds: string[]; kind: "warning" | "forfeit" | "disqualify"; rounds: number[]; note: string }
  );

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
export type NewEvent = DistributiveOmit<SessionEvent, "seq" | "at">;

/** One member's round, for the results screen: P&L by instrument as a share of the sleeve's capital. */
export interface MemberRoundDetail {
  /** Capital the components are measured against (after any auction award landed). */
  capitalBase: number;
  return: number;
  capitalEnd: number;
  applied: SleeveWeights;
  components: { w2: number; w10: number; w30: number; equityFutures: number; steepener: number; cash: number; repo: number; tradingCost: number };
  tradingCostUsd: number;
  forcedSaleCostUsd: number;
  awardGainUsd: number;
  /** Face value of auction bonds assigned to this member. */
  award: number;
  drawdownStop: boolean;
}

/** The parts of a fund's round that the screens explain; not used by scoring or replay. */
export interface RoundDetail {
  benchmarkReturn: number;
  margin: { variationMargin: number; buffer: number; met: boolean; shortfall: number; penaltyPoints: number };
  members: Record<string, MemberRoundDetail>;
  bank: { htmIncome: number; unrealized: number; runProbability: number; run: boolean } | null;
}

/** What the log keeps for each fund after a round: the score inputs and the next state. */
export interface ResolvedFund {
  fundReturn: number;
  normalizedExcess: number;
  penaltyPoints: number;
  penalties: PenaltyCounts;
  /** Interval score of the fund's forecast, in bp, or null if none was submitted. */
  forecastIntervalScore: number | null;
  next: FundState;
  sleeves: Record<string, SleeveState>;
  book: HtmLot[];
  /** Absent in logs written before the clients existed. */
  detail?: RoundDetail;
}

/** Append-only event log. Persistence (SQLite) belongs to the server; this keeps order and numbering. */
export class EventLog {
  private readonly events: SessionEvent[] = [];
  private readonly clock: () => number;
  constructor(clock: () => number = () => Date.now()) {
    this.clock = clock;
  }

  append(event: NewEvent): SessionEvent {
    const full = { ...event, seq: this.events.length + 1, at: this.clock() } as SessionEvent;
    this.events.push(full);
    return full;
  }

  all(): readonly SessionEvent[] {
    return this.events;
  }
}

// --- Desk head capital moves ---------------------------------------------------

/**
 * Rounds in a row without an entry before a team member's capital returns to
 * the desk head, or a fund goes inactive (spec: Dropouts and late joins).
 */
export const MISSED_ROUNDS_LIMIT = 2;

/** The desk head may move up to this share of fund capital between members each round. */
export const DESK_HEAD_REALLOC_MAX = 0.2;

export interface CapitalMove {
  from: string;
  to: string;
  /** Dollars of capital. */
  amount: number;
}

/**
 * Check a desk head's capital moves against the round's 20% budget (spec:
 * Round loop, desk huddle). Positions are weights, so a member who receives
 * capital holds the same mix on a larger base.
 */
export function validateCapitalMoves(
  sleeves: Readonly<Record<string, SleeveState>>,
  movedSoFar: number,
  moves: readonly CapitalMove[],
): { ok: boolean; violations: string[] } {
  const v: string[] = [];
  const capital = Object.values(sleeves).reduce((x, y) => x + y.capital, 0);
  const left = new Map(Object.entries(sleeves).map(([id, x]) => [id, x.capital]));
  let total = movedSoFar;
  for (const m of moves) {
    const from = left.get(m.from);
    const to = left.get(m.to);
    if (from === undefined || to === undefined) v.push("moves must be between members of the fund");
    else if (m.from === m.to) v.push("a move needs two different members");
    else if (!(m.amount > 0) || !Number.isFinite(m.amount)) v.push("a move needs a positive amount");
    else if (m.amount > from + 1e-6) v.push(`${m.from} has only $${Math.round(from)} to move`);
    else {
      left.set(m.from, from - m.amount);
      left.set(m.to, to + m.amount);
      total += m.amount;
    }
  }
  if (total > DESK_HEAD_REALLOC_MAX * capital + 1e-6) v.push(`moves this round may total at most ${DESK_HEAD_REALLOC_MAX * 100}% of fund capital`);
  return { ok: v.length === 0, violations: v };
}

// --- State ------------------------------------------------------------------

export interface FundRecord {
  fund: FundState;
  visible: boolean;
  sleeves: Record<string, SleeveState>;
  book: HtmLot[];
}

export interface OpenAuction {
  offering: number;
  agentState: AgentMarketState;
  bids: Record<string, PlayerAuctionBid>;
  cleared: { stopOut: number; tailImpactBp: number; awards: Record<string, number> } | null;
  /** The desk head's split of each fund's award across members; pro rata by capital when absent. */
  assignments: Record<string, Record<string, number>>;
}

export interface OpenRound {
  round: number;
  episodeId: string;
  offsetBp: number;
  finalRound: boolean;
  runCertain: boolean;
  locked: boolean;
  allocations: Record<string, Record<string, SleeveWeights>>;
  tags: Record<string, "afs" | "htm">;
  forecasts: Record<string, { lower: number; upper: number }>;
  auction: OpenAuction | null;
  /** Capital each fund's desk head has moved between members this round, in dollars. */
  moved: Record<string, number>;
}

export interface SessionState {
  seed: string;
  rounds: number;
  format: "in_person" | "remote" | "hybrid";
  plan: ResolvedPlan | null;
  funds: Record<string, FundRecord>;
  open: OpenRound | null;
  /** Score inputs per resolved round, one entry per fund. */
  history: RoundEntry[][];
  forfeits: Array<{ fundId: string; round: number }>;
  disqualified: string[];
  flags: Flag[];
}

export const emptySession = (): SessionState => ({
  seed: "",
  rounds: 8,
  format: "in_person",
  plan: null,
  funds: {},
  open: null,
  history: [],
  forfeits: [],
  disqualified: [],
  flags: [],
});

/** Apply one event. Pure: returns a new state and never mutates the old one. */
export function reduce(prev: SessionState, e: SessionEvent): SessionState {
  // State is plain JSON, so a JSON round-trip is a full copy (no runtime globals needed).
  const s: SessionState = JSON.parse(JSON.stringify(prev));
  applyEvent(s, e);
  return s;
}

/**
 * Apply one event in place, for an owner that holds the only copy of the
 * state (the server, where copying a 1,000-player state per event would
 * dominate the cost). Nothing in the event is aliased into the state.
 */
export function applyEvent(s: SessionState, e: SessionEvent): void {
  switch (e.type) {
    case "session.created":
      s.seed = e.seed;
      s.rounds = e.rounds;
      s.format = e.format;
      s.plan = e.plan ? (JSON.parse(JSON.stringify(e.plan)) as ResolvedPlan) : null;
      break;
    case "fund.registered": {
      const each = e.capital / e.memberIds.length;
      s.funds[e.fundId] = {
        fund: { fundId: e.fundId, role: e.role, tier: e.tier, originalCapital: e.capital, index: 1, peak: 1 },
        visible: e.visible,
        sleeves: Object.fromEntries(
          e.memberIds.map((id) => [id, { memberId: id, capital: each, weights: NO_POSITIONS, index: 1, peak: 1, activeIndex: 1, activePeak: 1, halfCapital: false }]),
        ),
        book: [],
      };
      break;
    }
    case "round.opened":
      s.open = {
        round: e.round, episodeId: e.episodeId, offsetBp: e.offsetBp, finalRound: e.finalRound, runCertain: e.runCertain,
        locked: false, allocations: {}, tags: {}, forecasts: {}, moved: {},
        auction: e.auction ? { offering: e.auction.offering, agentState: { ...e.auction.agentState, tags: [...e.auction.agentState.tags] }, bids: {}, cleared: null, assignments: {} } : null,
      };
      break;
    case "auction.bid.submitted": {
      const a = s.open?.round === e.round && !s.open.locked ? s.open.auction : null;
      if (a && !a.cleared) a.bids[e.bid.fundId] = JSON.parse(JSON.stringify(e.bid)) as PlayerAuctionBid; // bids after the clearing are ignored
      break;
    }
    case "auction.cleared": {
      const a = s.open?.round === e.round ? s.open.auction : null;
      if (a && !a.cleared) a.cleared = { stopOut: e.stopOut, tailImpactBp: e.tailImpactBp, awards: { ...e.playerAwards } };
      break;
    }
    case "auction.assigned": {
      const a = s.open?.round === e.round && !s.open.locked ? s.open.auction : null;
      const award = a?.cleared?.awards[e.fundId] ?? 0;
      const members = s.funds[e.fundId]?.sleeves ?? {};
      const sum = Object.values(e.byMember).reduce((x, y) => x + y, 0);
      const valid =
        award > 0 && Math.abs(sum - award) <= 1 && Object.entries(e.byMember).every(([id, x]) => id in members && x >= 0);
      if (a && valid) a.assignments[e.fundId] = { ...e.byMember }; // an invalid split leaves the pro-rata default
      break;
    }
    case "capital.moved": {
      const open = s.open;
      const rec = s.funds[e.fundId];
      if (!open || open.round !== e.round || open.locked || !rec) break;
      const moved = open.moved[e.fundId] ?? 0;
      if (!validateCapitalMoves(rec.sleeves, moved, e.moves).ok) break; // an invalid set of moves changes nothing
      for (const m of e.moves) {
        rec.sleeves[m.from]!.capital -= m.amount;
        rec.sleeves[m.to]!.capital += m.amount;
      }
      open.moved[e.fundId] = moved + e.moves.reduce((x, m) => x + m.amount, 0);
      break;
    }
    case "capital.returned": {
      const open = s.open;
      const rec = s.funds[e.fundId];
      if (!open || open.round !== e.round || open.locked || !rec) break;
      const from = rec.sleeves[e.from];
      const to = rec.sleeves[e.to];
      if (!from || !to || e.from === e.to) break;
      to.capital += from.capital;
      from.capital = 0;
      break;
    }
    case "allocation.submitted":
    case "bank.tagged":
    case "forecast.submitted": {
      const open = s.open;
      if (!open || open.round !== e.round || open.locked) break; // late input is ignored, as at a real lock
      if (e.type === "allocation.submitted") (open.allocations[e.fundId] ??= {})[e.memberId] = { ...e.weights };
      else if (e.type === "bank.tagged") open.tags[e.fundId] = e.tag;
      else if (e.memberId === null) open.forecasts[e.fundId] = { lower: e.lower, upper: e.upper };
      break;
    }
    case "round.locked":
      if (s.open && s.open.round === e.round) s.open.locked = true;
      break;
    case "round.resolved": {
      const entries: RoundEntry[] = [];
      for (const [fundId, r] of Object.entries(e.results)) {
        const rec = s.funds[fundId];
        if (!rec) continue;
        rec.fund = { ...r.next };
        rec.sleeves = JSON.parse(JSON.stringify(r.sleeves));
        rec.book = JSON.parse(JSON.stringify(r.book));
        entries.push({
          id: fundId,
          visible: rec.visible,
          normalizedExcess: r.normalizedExcess,
          forecastIntervalScore: r.forecastIntervalScore,
          penalties: r.penalties,
        });
      }
      s.history.push(entries);
      s.open = null;
      break;
    }
    case "flag.raised":
      s.flags.push({ ...e.flag, subjects: [...e.flag.subjects], rounds: [...e.flag.rounds] });
      break;
    case "sanction.applied":
      if (e.kind === "forfeit") for (const fundId of e.fundIds) for (const round of e.rounds) s.forfeits.push({ fundId, round });
      if (e.kind === "disqualify") s.disqualified.push(...e.fundIds);
      break;
  }
}

/** The when-issued yield: the 10y where the window opens, quoted to 0.1bp like the bids. */
export const whenIssuedFor = (window: MarketWindow): number => (Math.round((windowStart(window).curve["10y"] / 1e-4) * 10) / 10) * 1e-4;

/**
 * Clear the open round's auction: player bids with the seeded agent bids,
 * at a when-issued yield equal to the 10y where the window starts. Pure in
 * (state, window), so a replay reproduces it.
 */
export function clearRoundAuction(state: SessionState, window: MarketWindow): Extract<NewEvent, { type: "auction.cleared" }> {
  const open = state.open;
  const a = open?.auction;
  if (!open || !a) throw new Error("no auction is open this round");
  const whenIssued = whenIssuedFor(window);
  const playerBids = Object.values(a.bids).flatMap((bid) => {
    const rec = state.funds[bid.fundId];
    return rec ? [{ tier: rec.fund.tier, bid }] : [];
  });
  const run = runRoundAuction({
    offering: a.offering,
    whenIssued,
    playerBids,
    agentState: a.agentState,
    rng: createRng(`${state.seed}:round-${open.round}:auction`),
  }, state.plan ? roundAuctionRules(state.plan, open.round) : AUCTION_RULES);
  const stopOut = Number.isNaN(run.result.stopOut) ? whenIssued : run.result.stopOut;
  return { type: "auction.cleared", round: open.round, whenIssued, stopOut, result: run.result, playerAwards: run.playerAwards, tailImpactBp: run.tailImpactBp };
}

/**
 * Resolve the locked round for every fund. Pure in (state, window): the same
 * inputs always produce the same results, so a replay reproduces them. A
 * member who submitted nothing keeps their drifted positions. Each bank's
 * deposit-run draw comes from its own seeded stream. In an auction round the
 * secondary 10y carries the tail impact, and awarded bonds land in members'
 * sleeves at the stop-out; a member who submitted nothing keeps them.
 */
export function resolveLockedRound(state: SessionState, window: MarketWindow): Extract<NewEvent, { type: "round.resolved" }> {
  const open = state.open;
  if (!open || !open.locked) throw new Error("the round must be open and locked before it is resolved");
  const cleared = open.auction?.cleared ?? null;
  const win = cleared ? applyTailImpact(window, cleared.tailImpactBp) : window;
  const marketYield = windowStart(win).curve["10y"];
  const tenYearOutcomeBp = windowEnd(win).curve["10y"] / 1e-4;
  const results: Record<string, ResolvedFund> = {};
  const params = state.plan ? { params: roundCosts(state.plan, open.round) } : {};

  for (const [fundId, rec] of Object.entries(state.funds)) {
    const sleeves = Object.values(rec.sleeves);
    const fundAward = cleared?.awards[fundId] ?? 0;
    const split = fundAward > 0 ? (open.auction?.assignments[fundId] ?? proRataAssignment(fundAward, sleeves)) : {};
    const members = sleeves.map((sleeve) => {
      const notional = split[sleeve.memberId] ?? 0;
      const award: Award | null = cleared && notional > 0 ? { notional, stopOut: cleared.stopOut } : null;
      const held = award ? awardedSleeve(sleeve, award, marketYield).sleeve.weights : sleeve.weights;
      const target = open.allocations[fundId]?.[sleeve.memberId] ?? held;
      return award ? { sleeve, target, award } : { sleeve, target };
    });
    let r: FundRoundResult;
    let book: HtmLot[] = rec.book;
    let bankDetail: RoundDetail["bank"] = null;
    if (rec.fund.role === "bank") {
      const bank = resolveBankRound({
        fund: rec.fund,
        members,
        window: win,
        ...params,
        bank: {
          tag: open.tags[fundId] ?? "afs",
          book: rec.book,
          runCertain: open.runCertain,
          rng: createRng(`${state.seed}:round-${open.round}:bank:${fundId}`),
          finalRound: open.finalRound,
        },
      });
      r = bank;
      book = bank.bank.book;
      bankDetail = { htmIncome: bank.bank.htmIncome, unrealized: bank.bank.unrealized, runProbability: bank.bank.runProbability, run: bank.bank.run !== null };
    } else {
      r = resolveFundRound({ fund: rec.fund, members, window: win, ...params });
    }
    const f = open.forecasts[fundId];
    results[fundId] = {
      fundReturn: r.fundReturn,
      normalizedExcess: r.normalizedExcess,
      penaltyPoints: r.penaltyPoints,
      penalties: {
        blowUps: r.blowUp ? 1 : 0,
        marginShortfalls: r.margin.met ? 0 : 1,
        marginShortfallPoints: r.margin.penaltyPoints,
        drawdownStops: r.drawdownStops,
      },
      forecastIntervalScore: f ? intervalScore(f.lower / 1e-4, f.upper / 1e-4, tenYearOutcomeBp) : null,
      next: r.next,
      sleeves: Object.fromEntries(r.members.map((m) => [m.memberId, m.next])),
      book,
      detail: {
        benchmarkReturn: r.benchmarkReturn,
        margin: { variationMargin: r.margin.variationMargin, buffer: r.margin.buffer, met: r.margin.met, shortfall: r.margin.shortfall, penaltyPoints: r.margin.penaltyPoints },
        members: Object.fromEntries(
          r.members.map((m) => {
            const c = m.components;
            const detail: MemberRoundDetail = {
              capitalBase: m.return > -1 ? m.capitalEnd / (1 + m.return) : (rec.sleeves[m.memberId]?.capital ?? 0),
              return: m.return,
              capitalEnd: m.capitalEnd,
              applied: { ...m.appliedWeights },
              components: { w2: c.bonds["2y"], w10: c.bonds["10y"], w30: c.bonds["30y"], equityFutures: c.equityFutures, steepener: c.steepener, cash: c.cash, repo: c.repo, tradingCost: c.tradingCost },
              tradingCostUsd: m.tradingCostUsd,
              forcedSaleCostUsd: m.forcedSaleCostUsd,
              awardGainUsd: m.awardGainUsd,
              award: split[m.memberId] ?? 0,
              drawdownStop: m.drawdownStop,
            };
            return [m.memberId, detail];
          }),
        ),
        bank: bankDetail,
      },
    };
  }
  return { type: "round.resolved", round: open.round, results };
}

export interface ReplayMismatch {
  seq: number;
  round: number;
  fundId: string;
  /** For an auction clearing, `fundId` is "auction" on a stop-out mismatch. */
  field: "fundReturn" | "normalizedExcess" | "penaltyPoints" | "missing" | "stopOut" | "award";
  logged: number | null;
  recomputed: number | null;
}

/**
 * Rebuild a session from its log. Every logged auction clearing and round
 * result is recomputed from the state before it and compared; any
 * difference is reported. The logged event is then applied, so later rounds
 * follow the log.
 */
export function replay(
  events: readonly SessionEvent[],
  windowFor: (episodeId: string, offsetBp: number) => MarketWindow,
  tolerance = 1e-12,
): { state: SessionState; mismatches: ReplayMismatch[] } {
  // The replay owns its state, so events apply in place; a copy per event made a 1,000-player session take a minute.
  const state = emptySession();
  const mismatches: ReplayMismatch[] = [];
  for (const e of events) {
    if (e.type === "auction.cleared" && state.open?.auction && !state.open.auction.cleared) {
      const open = state.open;
      const again = clearRoundAuction(state, windowFor(open.episodeId, open.offsetBp));
      if (!(Math.abs(e.stopOut - again.stopOut) <= tolerance)) {
        mismatches.push({ seq: e.seq, round: e.round, fundId: "auction", field: "stopOut", logged: e.stopOut, recomputed: again.stopOut });
      }
      for (const fundId of new Set([...Object.keys(e.playerAwards), ...Object.keys(again.playerAwards)])) {
        const logged = e.playerAwards[fundId] ?? 0;
        const redo = again.playerAwards[fundId] ?? 0;
        if (Math.abs(logged - redo) > 1e-6) mismatches.push({ seq: e.seq, round: e.round, fundId, field: "award", logged, recomputed: redo });
      }
    }
    if (e.type === "round.resolved") {
      const open = state.open;
      if (!open) throw new Error(`event ${e.seq}: round resolved with no open round`);
      const again = resolveLockedRound(state, windowFor(open.episodeId, open.offsetBp));
      const fundIds = new Set([...Object.keys(e.results), ...Object.keys(again.results)]);
      for (const fundId of fundIds) {
        const logged = e.results[fundId];
        const redo = again.results[fundId];
        if (!logged || !redo) {
          mismatches.push({ seq: e.seq, round: e.round, fundId, field: "missing", logged: null, recomputed: null });
          continue;
        }
        for (const field of ["fundReturn", "normalizedExcess", "penaltyPoints"] as const) {
          if (Math.abs(logged[field] - redo[field]) > tolerance) {
            mismatches.push({ seq: e.seq, round: e.round, fundId, field, logged: logged[field], recomputed: redo[field] });
          }
        }
      }
    }
    applyEvent(state, e);
  }
  return { state, mismatches };
}

/**
 * Session scores from the resolved history. A forfeited round ranks the fund
 * last for that round (zero round points); disqualified funds keep their
 * scores but are marked ineligible for awards.
 */
export function scoresFromState(state: SessionState): Array<EntrantScore & { eligible: boolean }> {
  const history = state.history.map((entries, i) => {
    const round = i + 1;
    const floor = Math.min(...entries.map((x) => x.normalizedExcess)) - 1;
    return entries.map((x) =>
      state.forfeits.some((f) => f.fundId === x.id && f.round === round) ? { ...x, normalizedExcess: floor } : x,
    );
  });
  return scoreSession(history).map((s) => ({ ...s, eligible: s.visible && !state.disqualified.includes(s.id) }));
}
