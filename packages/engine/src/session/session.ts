import { createRng } from "../core/rng.ts";
import { type MarketWindow, windowEnd } from "../market/window.ts";
import type { SleeveWeights } from "../pricing/instruments.ts";
import type { HtmLot } from "../roles/bankBook.ts";
import type { Role } from "../roles/mandates.ts";
import type { Tier } from "../risk/limits.ts";
import { resolveBankRound } from "../round/resolveBank.ts";
import { type FundRoundResult, type FundState, NO_POSITIONS, resolveFundRound, type SleeveState } from "../round/resolveFund.ts";
import type { PenaltyCounts } from "../scoring/fundScore.ts";
import { intervalScore } from "../scoring/intervalScore.ts";
import { type EntrantScore, type RoundEntry, scoreSession } from "../scoring/session.ts";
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
    | { type: "session.created"; seed: string; rounds: number; format: "in_person" | "remote" | "hybrid" }
    | { type: "fund.registered"; fundId: string; role: Role; tier: Tier; capital: number; memberIds: string[]; visible: boolean }
    | { type: "round.opened"; round: number; episodeId: string; offsetBp: number; finalRound: boolean; runCertain: boolean }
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
}

/** Append-only event log. Persistence (SQLite) belongs to the server; this keeps order and numbering. */
export class EventLog {
  private readonly events: SessionEvent[] = [];
  constructor(private readonly clock: () => number = () => Date.now()) {}

  append(event: NewEvent): SessionEvent {
    const full = { ...event, seq: this.events.length + 1, at: this.clock() } as SessionEvent;
    this.events.push(full);
    return full;
  }

  all(): readonly SessionEvent[] {
    return this.events;
  }
}

// --- State ------------------------------------------------------------------

export interface FundRecord {
  fund: FundState;
  visible: boolean;
  sleeves: Record<string, SleeveState>;
  book: HtmLot[];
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
}

export interface SessionState {
  seed: string;
  rounds: number;
  format: "in_person" | "remote" | "hybrid";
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
  switch (e.type) {
    case "session.created":
      s.seed = e.seed;
      s.rounds = e.rounds;
      s.format = e.format;
      break;
    case "fund.registered": {
      const each = e.capital / e.memberIds.length;
      s.funds[e.fundId] = {
        fund: { fundId: e.fundId, role: e.role, tier: e.tier, originalCapital: e.capital, index: 1, peak: 1 },
        visible: e.visible,
        sleeves: Object.fromEntries(
          e.memberIds.map((id) => [id, { memberId: id, capital: each, weights: NO_POSITIONS, index: 1, peak: 1, halfCapital: false }]),
        ),
        book: [],
      };
      break;
    }
    case "round.opened":
      s.open = {
        round: e.round, episodeId: e.episodeId, offsetBp: e.offsetBp, finalRound: e.finalRound, runCertain: e.runCertain,
        locked: false, allocations: {}, tags: {}, forecasts: {},
      };
      break;
    case "allocation.submitted":
    case "bank.tagged":
    case "forecast.submitted": {
      const open = s.open;
      if (!open || open.round !== e.round || open.locked) break; // late input is ignored, as at a real lock
      if (e.type === "allocation.submitted") (open.allocations[e.fundId] ??= {})[e.memberId] = e.weights;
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
        rec.fund = r.next;
        rec.sleeves = r.sleeves;
        rec.book = r.book;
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
      s.flags.push(e.flag);
      break;
    case "sanction.applied":
      if (e.kind === "forfeit") for (const fundId of e.fundIds) for (const round of e.rounds) s.forfeits.push({ fundId, round });
      if (e.kind === "disqualify") s.disqualified.push(...e.fundIds);
      break;
  }
  return s;
}

/**
 * Resolve the locked round for every fund. Pure in (state, window): the same
 * inputs always produce the same results, so a replay reproduces them. A
 * member who submitted nothing keeps their drifted positions. Each bank's
 * deposit-run draw comes from its own seeded stream.
 */
export function resolveLockedRound(state: SessionState, window: MarketWindow): Extract<NewEvent, { type: "round.resolved" }> {
  const open = state.open;
  if (!open || !open.locked) throw new Error("the round must be open and locked before it is resolved");
  const tenYearOutcomeBp = windowEnd(window).curve["10y"] / 1e-4;
  const results: Record<string, ResolvedFund> = {};

  for (const [fundId, rec] of Object.entries(state.funds)) {
    const members = Object.values(rec.sleeves).map((sleeve) => ({
      sleeve,
      target: open.allocations[fundId]?.[sleeve.memberId] ?? sleeve.weights,
    }));
    let r: FundRoundResult;
    let book: HtmLot[] = rec.book;
    if (rec.fund.role === "bank") {
      const bank = resolveBankRound({
        fund: rec.fund,
        members,
        window,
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
    } else {
      r = resolveFundRound({ fund: rec.fund, members, window });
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
    };
  }
  return { type: "round.resolved", round: open.round, results };
}

export interface ReplayMismatch {
  seq: number;
  round: number;
  fundId: string;
  field: "fundReturn" | "normalizedExcess" | "penaltyPoints" | "missing";
  logged: number | null;
  recomputed: number | null;
}

/**
 * Rebuild a session from its log. Every logged round result is recomputed
 * from the state before it and compared; any difference is reported. The
 * logged result is then applied, so later rounds follow the log.
 */
export function replay(
  events: readonly SessionEvent[],
  windowFor: (episodeId: string, offsetBp: number) => MarketWindow,
  tolerance = 1e-12,
): { state: SessionState; mismatches: ReplayMismatch[] } {
  let state = emptySession();
  const mismatches: ReplayMismatch[] = [];
  for (const e of events) {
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
    state = reduce(state, e);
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
