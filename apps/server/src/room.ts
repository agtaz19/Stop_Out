import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  type AgentPanel,
  auctionMarketState,
  autoLeaderboardRounds,
  BP,
  benchmarkWeights,
  type CapitalMove,
  checkAllocation,
  checkSessionSize,
  clearRoundAuction,
  createRng,
  deskHeadFor,
  detectAccountIntegrity,
  detectAuctionClusters,
  detectAuctionRings,
  detectCopyTiming,
  detectMirrorPairs,
  drawCurveOffsetBp,
  type DrawOverride,
  drawRoster,
  emptySession,
  type EpisodeFile,
  episodeAgentPanel,
  type Flag,
  houseFundTarget,
  type HouseStrategy,
  isBlinded,
  type MarketWindow,
  NO_POSITIONS,
  type PlayerAuctionBid,
  plannedRoundOpening,
  sourceKey,
  planWindowLoader,
  applyEvent,
  replay,
  type ReplayMismatch,
  resolveLockedRound,
  type ResolvedPlan,
  type RiskVector,
  type Role,
  riskVector,
  roundAuctionRules,
  type RosterEntry,
  type SessionState,
  type SleeveWeights,
  stressMultiplier,
  type Submission,
  validateAssignment,
  validateAuctionBid,
  validateCapitalMoves,
  whenIssuedFor,
  windowEnd,
  windowStart,
  AUCTION_CLUSTER_MAX_BIDDERS,
  type PenaltyCounts,
  type Curve,
  modifiedDuration,
  type RoundDetail,
  TENORS,
  applyTailImpact,
  MISSED_ROUNDS_LIMIT,
  SESSION_LIMITS,
} from "@stop-out/engine";
import type { Clock } from "./clock.ts";
import { isEngineEvent, type NewRoomEvent, type Phase, type RoomEvent } from "./events.ts";
import type { EventStore } from "./store.ts";

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const secret = (): string => randomBytes(18).toString("base64url");
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const randomCode = (n = 6): string => Array.from(randomBytes(n), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");

const WEIGHT_KEYS = ["w2", "w10", "w30", "equityFutures", "steepener"] as const;
/** The 10y may not be forecast outside this band (decimal yields). */
const FORECAST_BAND: readonly [number, number] = [-0.05, 0.3];
export const MAX_TEAM_SIZE = 5;
const MIN_SCALED_PHASE_MS = 300;
/**
 * How long after a phase's deadline the server still takes entries, in real
 * milliseconds. Phones stop taking edits at the deadline, so this only lets
 * an autosave already in flight over a slow venue network land before the
 * lock. Nothing new is shown to anyone during it, so it gives no edge.
 */
export const LOCK_GRACE_MS = 1000;

export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/**
 * A record's own entry for a key from outside, or undefined. A plain lookup
 * of "__proto__" or "constructor" would reach Object.prototype, and writing
 * through it would change every object in the process.
 */
/** Compare two hex digests in constant time. */
export function sameHash(a: string, b: string): boolean {
  return a.length === b.length && a.length > 0 && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function own<T>(rec: Readonly<Record<string, T>>, key: unknown): T | undefined {
  return typeof key === "string" && Object.hasOwn(rec, key) ? rec[key] : undefined;
}

/** Returned to a phone that is not yet approved as a player's new device; the client waits and retries. */
export const DEVICE_PENDING = "this device is waiting for the facilitator's approval";
export const MAX_ANNOUNCEMENT = 200;

export interface Player {
  playerId: string;
  name: string;
  tokenHash: string;
  teamId: string | null;
  status: "pending" | "approved" | "rejected";
  devices: string[];
  /** Devices waiting for the facilitator's approval (a new phone after registration closed). */
  pendingDevices: string[];
  fundId: string | null;
  /** Accepted the rules sheet's attestation in the lobby. */
  attested: boolean;
}

export interface Team {
  teamId: string;
  name: string;
  joinCode: string;
  memberIds: string[];
}

export interface FundMeta {
  entryId: string | null;
  name: string;
  deskOrder: string[];
  house: HouseStrategy | null;
}

export interface FundRoundResult {
  fundReturn: number;
  normalizedExcess: number;
  penalties: PenaltyCounts;
  penaltyPoints: number;
  capitalStart: number;
  capitalEnd: number;
  forecastIntervalScore: number | null;
  /** Fund drawdown from its peak after the round (tie-break input). */
  drawdown: number;
  detail: RoundDetail | null;
}

/** What a resolved round leaves for the views: the market's path and each fund's result. */
export interface RoundRecord {
  round: number;
  /** The market's key; revealed to players only at the end. */
  episodeId: string;
  offsetBp: number;
  /** The 10y each trading day, blinded (no dates, which could name the episode). */
  path10y: number[];
  peakVix: number;
  tenYearMoveBp: number;
  results: Record<string, FundRoundResult>;
  /** Mean weights of visible funds by role, at the lock. */
  positioning: Partial<Record<Role, { funds: number; mean: SleeveWeights }>>;
  auction: { offering: number; whenIssued: number; stopOut: number; bidToCover: number; tailBp: number; bidders: number; awards: Record<string, number> } | null;
  /** The blinded curve where the window opened and where it ended (auction tail included). */
  startCurve: Curve;
  endCurve: Curve;
  vixStart: number;
  /** How the room's visible funds sat against their benchmarks at the lock. */
  room: { duration: { longer: number; neutral: number; shorter: number }; equity: { over: number; neutral: number; under: number } };
}

/** Duration in years of a weight vector's bonds (steepener excluded). */
function durationOf(w: SleeveWeights, curve: Curve): number {
  const md = (k: "2y" | "10y" | "30y") => modifiedDuration(curve[k], TENORS[k], curve[k]);
  return w.w2 * md("2y") + w.w10 * md("10y") + w.w30 * md("30y");
}

/** Duration differences under a quarter year, and equity within 5 points, count as neutral. */
const DURATION_NEUTRAL_YEARS = 0.25;
const EQUITY_NEUTRAL = 0.05;

export interface RoomState {
  roomId: string;
  roomCode: string;
  facilitatorKeyHash: string;
  hostKeyHash: string;
  autoApprove: boolean;
  timeScale: number;
  players: Record<string, Player>;
  tokenIndex: Record<string, string>;
  teams: Record<string, Team>;
  teamByCode: Record<string, string>;
  registrationClosed: boolean;
  funds: Record<string, FundMeta>;
  phase: Phase;
  round: number;
  phaseAt: number;
  durationMs: number | null;
  pausedRemainingMs: number | null;
  deskHeads: Record<string, string>;
  /** Each player's private forecast this round. */
  memberForecasts: Record<string, { lower: number; upper: number }>;
  /** When each fund's last accepted allocation arrived this round (copy-timing monitor). */
  submittedAt: Record<string, number>;
  tradingOpenedAt: number;
  flagReviews: Record<number, { outcome: "dismissed" | "upheld"; note: string }>;
  /** The facilitator's message on the shared monitor. */
  announcement: { text: string; at: number } | null;
  /** When the facilitator confirmed the final awards (only once the session is over and no flag is open). */
  awardsConfirmedAt: number | null;
  lastLockAt: number | null;
  /** Players who made an entry in the open round (forecast, allocation, or a desk head action). */
  entered: Record<string, true>;
  /** Rounds in a row each seated player has made no entry, counted at each lock. */
  missed: Record<string, number>;
  /** Funds that went inactive (every member missed two rounds in a row); they stay ranked but lose award eligibility. */
  inactiveFunds: string[];
  engine: SessionState;
  rounds: RoundRecord[];
  monitor: {
    vectorsByRound: RiskVector[][];
    submissionsByRound: Submission[][];
    auctions: Array<{
      round: number;
      whenIssued: number;
      offering: number;
      stopOut: number;
      bidToCover: number;
      tailBp: number;
      bids: Array<{ fundId: string; yield: number; size: number }>;
      allottedAtHigh: number;
      accepted: number;
      shares: Record<string, number>;
      /** Every bidder's award, agents included (bidder ids "fund:F1" for funds). */
      awards: Record<string, number>;
    }>;
  };
  seq: number;
}

export interface RoomDeps {
  store: EventStore;
  clock: Clock;
  /** Built episode files by id (data/episodes/<id>.json); needed only for curated and custom real rounds. */
  loadEpisode?: (key: string) => EpisodeFile;
  /** Told about a phase change that failed; the room pauses instead of crashing the process. */
  onError?: (err: unknown, room: Room) => void;
}

/** Which clients a change concerns: everyone, or only the listed players (the host and facilitator always). */
export interface Change {
  all: boolean;
  players: Set<string>;
}

const emptyState = (roomId: string): RoomState => ({
  roomId,
  roomCode: "",
  facilitatorKeyHash: "",
  hostKeyHash: "",
  autoApprove: false,
  timeScale: 1,
  players: {},
  tokenIndex: {},
  teams: {},
  teamByCode: {},
  registrationClosed: false,
  funds: {},
  phase: "lobby",
  round: 0,
  phaseAt: 0,
  durationMs: null,
  pausedRemainingMs: null,
  deskHeads: {},
  memberForecasts: {},
  submittedAt: {},
  tradingOpenedAt: 0,
  flagReviews: {},
  announcement: null,
  awardsConfirmedAt: null,
  lastLockAt: null,
  entered: {},
  missed: {},
  inactiveFunds: [],
  engine: emptySession(),
  rounds: [],
  monitor: { vectorsByRound: [], submissionsByRound: [], auctions: [] },
  seq: 0,
});

function weightedHoldings(sleeves: ReadonlyArray<{ capital: number; weights: SleeveWeights }>): SleeveWeights {
  const K = sleeves.reduce((s, x) => s + x.capital, 0);
  const out: SleeveWeights = { ...NO_POSITIONS };
  if (K <= 0) return out;
  for (const s of sleeves) for (const k of WEIGHT_KEYS) out[k] += (s.weights[k] * s.capital) / K;
  return out;
}

const cleanName = (s: unknown, max: number): string | null => {
  if (typeof s !== "string") return null;
  const t = s.replace(/\s+/g, " ").trim();
  return t.length >= 1 && t.length <= max && !/[<>]/.test(t) ? t : null;
};

export function parseWeights(x: unknown): SleeveWeights | null {
  if (typeof x !== "object" || x === null) return null;
  const o = x as Record<string, unknown>;
  const w = { ...NO_POSITIONS };
  for (const k of WEIGHT_KEYS) {
    const v = o[k] ?? 0;
    if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 10) return null;
    w[k] = v;
  }
  return w;
}

function parseInterval(lower: unknown, upper: unknown): { lower: number; upper: number } | null {
  if (typeof lower !== "number" || typeof upper !== "number" || !Number.isFinite(lower) || !Number.isFinite(upper)) return null;
  if (!(lower < upper) || lower < FORECAST_BAND[0] || upper > FORECAST_BAND[1]) return null;
  return { lower, upper };
}

const flagKey = (f: Flag): string => `${f.monitor}|${[...f.subjects].sort().join(",")}`;

/**
 * One live session. Every change goes through the event log first and is
 * then applied, so a room rebuilt from its log after a restart is the room
 * that was running. Timers live here; only this clock decides what made a
 * phase's deadline.
 */
export class Room {
  state: RoomState;
  readonly plan: () => ResolvedPlan;
  private readonly deps: RoomDeps;
  private readonly windows = new Map<string, MarketWindow>();
  private loader: ((key: string, offsetBp: number) => MarketWindow) | null = null;
  private timer: unknown = null;
  private readonly listeners = new Set<(c: Change) => void>();
  /** Open connections per player; presence decides who stands in for an absent desk head. */
  private readonly presence = new Map<string, number>();
  /** Results of recent commands by client command id, so a retried command is not applied twice. */
  private readonly recent = new Map<string, Result<object>>();

  private constructor(deps: RoomDeps, roomId: string) {
    this.deps = deps;
    this.state = emptyState(roomId);
    this.plan = () => {
      const p = this.state.engine.plan;
      if (!p) throw new Error("the room has no plan");
      return p;
    };
  }

  // --- Creation and recovery --------------------------------------------------

  static create(
    deps: RoomDeps,
    input: { plan: ResolvedPlan; seed?: string; autoApprove?: boolean; timeScale?: number; roomId?: string },
  ): { room: Room; facilitatorKey: string; hostKey: string } {
    let code = randomCode();
    while (deps.store.codeTaken(code)) code = randomCode();
    const roomId = input.roomId ?? `room-${randomCode(10).toLowerCase()}`;
    deps.store.createRoom(roomId, code, deps.clock.now());
    const room = new Room(deps, roomId);
    const facilitatorKey = secret();
    const hostKey = secret();
    room.commit([
      {
        type: "room.created",
        roomCode: code,
        facilitatorKeyHash: sha256(facilitatorKey),
        hostKeyHash: sha256(hostKey),
        autoApprove: input.autoApprove ?? false,
        timeScale: input.timeScale ?? 1,
      },
      { type: "session.created", seed: input.seed ?? secret(), rounds: input.plan.rounds.length, format: input.plan.params.format, plan: input.plan },
    ]);
    return { room, facilitatorKey, hostKey };
  }

  /** Rebuild a room from its log and re-arm the phase timer; a deadline missed while down fires at once. */
  static restore(deps: RoomDeps, roomId: string, events: readonly RoomEvent[]): Room {
    const room = new Room(deps, roomId);
    for (const e of events) room.apply(e);
    room.arm();
    return room;
  }

  /** Recompute every logged auction and round result from the log and report any difference. */
  replayCheck(): ReplayMismatch[] {
    const events = this.deps.store.load(this.state.roomId).filter(isEngineEvent);
    return replay(events, (k, o) => this.window(k, o)).mismatches;
  }

  onChange(fn: (c: Change) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  dispose(): void {
    if (this.timer !== null) this.deps.clock.clearTimeout(this.timer);
    this.timer = null;
    this.listeners.clear();
  }

  // --- Log ---------------------------------------------------------------------

  private commit(events: readonly NewRoomEvent[]): RoomEvent[] {
    if (events.length === 0) return [];
    const at = this.deps.clock.now();
    const full = events.map((e, i) => ({ ...e, seq: this.state.seq + i + 1, at }) as RoomEvent);
    this.deps.store.appendAll(this.state.roomId, full);
    const change: Change = { all: false, players: new Set() };
    for (const e of full) {
      this.apply(e);
      this.scope(e, change);
    }
    for (const fn of this.listeners) fn(change);
    return full;
  }

  private scope(e: RoomEvent, c: Change): void {
    const fundMembers = (fundId: string) => Object.keys(this.state.engine.funds[fundId]?.sleeves ?? {});
    switch (e.type) {
      case "player.joined":
      case "device.seen":
      case "player.attested":
        c.players.add(e.playerId);
        break;
      case "player.status":
        for (const id of e.playerIds) c.players.add(id);
        break;
      case "allocation.submitted":
      case "bank.tagged":
      case "auction.bid.submitted":
      case "auction.assigned":
      case "capital.moved":
      case "capital.returned":
        for (const id of fundMembers("fundId" in e ? e.fundId : e.bid.fundId)) c.players.add(id);
        break;
      case "forecast.submitted":
        for (const id of fundMembers(e.fundId)) c.players.add(id);
        break;
      case "flag.raised":
      case "flag.reviewed":
      case "sanction.applied":
        break;
      default:
        c.all = true;
    }
  }

  /** Apply one logged event. Used live and on recovery, so it must not read the clock. */
  private apply(e: RoomEvent): void {
    const s = this.state;
    s.seq = e.seq;
    if (isEngineEvent(e)) {
      this.beforeEngine(e);
      applyEvent(s.engine, e);
      this.afterEngine(e);
      return;
    }
    switch (e.type) {
      case "room.created":
        s.roomCode = e.roomCode;
        s.facilitatorKeyHash = e.facilitatorKeyHash;
        s.hostKeyHash = e.hostKeyHash;
        s.autoApprove = e.autoApprove;
        s.timeScale = e.timeScale;
        break;
      case "team.created":
        s.teams[e.teamId] = { teamId: e.teamId, name: e.name, joinCode: e.joinCode, memberIds: [] };
        s.teamByCode[e.joinCode] = e.teamId;
        break;
      case "player.joined":
        s.players[e.playerId] = { playerId: e.playerId, name: e.name, tokenHash: e.tokenHash, teamId: e.teamId, status: "pending", devices: [], pendingDevices: [], fundId: null, attested: false };
        s.tokenIndex[e.tokenHash] = e.playerId;
        if (e.teamId) s.teams[e.teamId]?.memberIds.push(e.playerId);
        break;
      case "player.status":
        for (const id of e.playerIds) {
          const p = own(s.players, id);
          if (p) p.status = e.status;
        }
        break;
      case "device.seen": {
        const p = own(s.players, e.playerId);
        if (p && !p.devices.includes(e.deviceId)) p.devices.push(e.deviceId);
        break;
      }
      case "player.attested": {
        const p = own(s.players, e.playerId);
        if (p) p.attested = true;
        break;
      }
      case "registration.closed":
        s.registrationClosed = true;
        break;
      case "fund.entry":
        s.funds[e.fundId] = { entryId: e.entryId, name: e.name, deskOrder: e.deskOrder, house: e.house };
        for (const id of e.deskOrder) if (s.players[id]) s.players[id].fundId = e.fundId;
        break;
      case "desk.heads":
        s.deskHeads = e.heads;
        break;
      case "phase.started":
        s.phase = e.phase;
        s.round = e.round;
        s.phaseAt = e.at;
        s.durationMs = e.durationMs;
        s.pausedRemainingMs = null;
        if (e.phase === "briefing") {
          s.memberForecasts = {};
          s.submittedAt = {};
          s.entered = {};
        }
        if (e.phase === "trading") s.tradingOpenedAt = e.at;
        break;
      case "phase.paused":
        s.pausedRemainingMs = e.remainingMs;
        break;
      case "phase.resumed":
        s.phaseAt = e.at;
        s.durationMs = e.durationMs;
        s.pausedRemainingMs = null;
        break;
      case "flag.reviewed":
        s.flagReviews[e.index] = { outcome: e.outcome, note: e.note };
        break;
      case "awards.confirmed":
        s.awardsConfirmedAt = e.at;
        break;
      case "announcement.posted":
        s.announcement = e.text ? { text: e.text, at: e.at } : null;
        break;
      case "device.requested": {
        const p = own(s.players, e.playerId);
        if (p && !p.pendingDevices.includes(e.deviceId) && !p.devices.includes(e.deviceId)) p.pendingDevices.push(e.deviceId);
        break;
      }
      case "device.reviewed": {
        const p = own(s.players, e.playerId);
        if (!p) break;
        p.pendingDevices = p.pendingDevices.filter((d) => d !== e.deviceId);
        if (e.approved && !p.devices.includes(e.deviceId)) p.devices.push(e.deviceId);
        break;
      }
    }
  }

  /** Server-side bookkeeping that needs the state before an engine event. */
  private beforeEngine(e: RoomEvent): void {
    const s = this.state;
    const open = s.engine.open;
    if (e.type === "forecast.submitted" && e.memberId !== null && open && open.round === e.round && !open.locked) {
      s.memberForecasts[e.memberId] = { lower: e.lower, upper: e.upper };
    }
    if (e.type === "allocation.submitted" && open && open.round === e.round && !open.locked) s.submittedAt[e.fundId] = e.at;
    if (open && "round" in e && open.round === e.round && !open.locked) this.noteEntry(e);
    if (e.type === "auction.cleared" && open?.auction && !open.auction.cleared) {
      const bids = Object.values(open.auction.bids).flatMap((b) =>
        b.mode === "competitive" && s.funds[b.fundId]?.house === null ? b.bids.map((x) => ({ fundId: b.fundId, yield: x.yield, size: x.size })) : [],
      );
      s.monitor.auctions.push({
        round: e.round,
        whenIssued: e.whenIssued,
        offering: open.auction.offering,
        stopOut: e.stopOut,
        bidToCover: e.result.bidToCover,
        tailBp: e.result.tailBp,
        bids,
        allottedAtHigh: e.result.allottedAtHigh,
        accepted: e.result.accepted,
        shares: { ...e.result.shares },
        awards: { ...e.result.awards },
      });
    }
    if (e.type === "round.locked" && open && open.round === e.round) {
      this.recordMonitorInputs();
      this.countMisses();
      s.lastLockAt = e.at;
    }
    if (e.type === "round.resolved" && open) this.recordRound(e);
  }

  /** Record who made an entry this round; a desk head's fund-level actions count for the desk head. */
  private noteEntry(e: RoomEvent): void {
    const s = this.state;
    const mark = (id: string | undefined) => {
      if (id && s.players[id]) s.entered[id] = true;
    };
    switch (e.type) {
      case "allocation.submitted":
        return mark(e.memberId);
      case "forecast.submitted":
        return mark(e.memberId ?? s.deskHeads[e.fundId]);
      case "capital.moved":
      case "bank.tagged":
      case "auction.assigned":
        return mark(s.deskHeads[e.fundId]);
      case "auction.bid.submitted":
        return mark(s.deskHeads[e.bid.fundId]);
    }
  }

  /**
   * At each lock, count the rounds in a row each seated player made no entry
   * (spec: Dropouts and late joins). A fund whose members have all missed two
   * in a row goes inactive: it stays ranked but loses award eligibility.
   */
  private countMisses(): void {
    const s = this.state;
    const byFund = new Map<string, string[]>();
    for (const p of Object.values(s.players)) {
      if (p.status !== "approved" || !p.fundId || s.funds[p.fundId]?.house !== null) continue;
      s.missed[p.playerId] = s.entered[p.playerId] ? 0 : (s.missed[p.playerId] ?? 0) + 1;
      byFund.set(p.fundId, [...(byFund.get(p.fundId) ?? []), p.playerId]);
    }
    for (const [fundId, ids] of byFund) {
      if (ids.every((id) => (s.missed[id] ?? 0) >= MISSED_ROUNDS_LIMIT) && !s.inactiveFunds.includes(fundId)) s.inactiveFunds.push(fundId);
    }
  }

  /** Whether a player has missed enough rounds in a row to lose their share or seat. */
  absent(playerId: string): boolean {
    return (this.state.missed[playerId] ?? 0) >= MISSED_ROUNDS_LIMIT;
  }

  private afterEngine(e: RoomEvent): void {
    if (e.type === "round.opened") this.state.memberForecasts = {};
  }

  /** Risk vectors and submission times at the lock, for the pairwise monitors. */
  private recordMonitorInputs(): void {
    const s = this.state;
    const open = s.engine.open!;
    const win = this.window(open.episodeId, open.offsetBp);
    const curve = windowStart(win).curve;
    const vectors: RiskVector[] = [];
    const subs: Submission[] = [];
    for (const [fundId, rec] of Object.entries(s.engine.funds)) {
      if (!rec.visible) continue;
      const held = Object.values(rec.sleeves).map((x) => ({ capital: x.capital, weights: open.allocations[fundId]?.[x.memberId] ?? x.weights }));
      const v = riskVector(fundId, open.round, rec.fund.role, held, curve);
      vectors.push(v);
      const at = s.submittedAt[fundId];
      if (at !== undefined) {
        const bench = riskVector(fundId, open.round, rec.fund.role, held.map((h) => ({ capital: h.capital, weights: benchmarkWeights(rec.fund.role) })), curve);
        subs.push({ fundId, round: open.round, atMs: at - s.tradingOpenedAt, x: v.x.map((x, i) => x - bench.x[i]!) });
      }
    }
    s.monitor.vectorsByRound.push(vectors);
    s.monitor.submissionsByRound.push(subs);
  }

  private recordRound(e: Extract<RoomEvent, { type: "round.resolved" }>): void {
    const s = this.state;
    const open = s.engine.open!;
    const win = this.window(open.episodeId, open.offsetBp);
    const tail = open.auction?.cleared?.tailImpactBp ?? 0;
    const path10y = win.days.map((d, i) => d.curve["10y"] + (i === 0 ? 0 : tail * BP));
    const results: Record<string, FundRoundResult> = {};
    for (const [fundId, r] of Object.entries(e.results)) {
      const rec = s.engine.funds[fundId];
      if (!rec) continue;
      results[fundId] = {
        fundReturn: r.fundReturn,
        normalizedExcess: r.normalizedExcess,
        penalties: r.penalties,
        penaltyPoints: r.penaltyPoints,
        capitalStart: Object.values(rec.sleeves).reduce((x, y) => x + y.capital, 0),
        capitalEnd: Object.values(r.sleeves).reduce((x, y) => x + y.capital, 0),
        forecastIntervalScore: r.forecastIntervalScore,
        drawdown: r.next.peak > 0 ? 1 - r.next.index / r.next.peak : 0,
        detail: r.detail ?? null,
      };
    }
    const curve0 = windowStart(win).curve;
    const roomPos: RoundRecord["room"] = { duration: { longer: 0, neutral: 0, shorter: 0 }, equity: { over: 0, neutral: 0, under: 0 } };
    const positioning: RoundRecord["positioning"] = {};
    for (const [fundId, rec] of Object.entries(s.engine.funds)) {
      if (!rec.visible) continue;
      const held = Object.values(rec.sleeves).map((x) => ({ capital: x.capital, weights: open.allocations[fundId]?.[x.memberId] ?? x.weights }));
      const w = weightedHoldings(held);
      const bench = benchmarkWeights(rec.fund.role);
      const dd = durationOf(w, curve0) - durationOf(bench, curve0);
      roomPos.duration[dd > DURATION_NEUTRAL_YEARS ? "longer" : dd < -DURATION_NEUTRAL_YEARS ? "shorter" : "neutral"] += 1;
      const de = w.equityFutures - bench.equityFutures;
      roomPos.equity[de > EQUITY_NEUTRAL ? "over" : de < -EQUITY_NEUTRAL ? "under" : "neutral"] += 1;
      const p = (positioning[rec.fund.role] ??= { funds: 0, mean: { ...NO_POSITIONS } });
      for (const k of WEIGHT_KEYS) p.mean[k] = (p.mean[k] * p.funds + w[k]) / (p.funds + 1);
      p.funds += 1;
    }
    const cleared = open.auction?.cleared;
    const auctionLog = s.monitor.auctions.find((a) => a.round === open.round);
    const played = applyTailImpact(win, tail);
    s.rounds.push({
      round: open.round,
      episodeId: open.episodeId,
      offsetBp: open.offsetBp,
      path10y,
      peakVix: Math.max(...win.days.map((d) => d.vix)),
      tenYearMoveBp: (path10y[path10y.length - 1]! - path10y[0]!) / BP,
      results,
      positioning,
      auction:
        open.auction && cleared && auctionLog
          ? {
              offering: open.auction.offering,
              whenIssued: auctionLog.whenIssued,
              stopOut: cleared.stopOut,
              bidToCover: auctionLog.bidToCover,
              tailBp: auctionLog.tailBp,
              bidders: Object.keys(open.auction.bids).length,
              awards: cleared.awards,
            }
          : null,
      startCurve: { ...windowStart(win).curve },
      endCurve: { ...windowEnd(played).curve },
      vixStart: windowStart(win).vix,
      room: roomPos,
    });
  }

  // --- Markets -------------------------------------------------------------------

  window(key: string, offsetBp: number): MarketWindow {
    const id = `${key}@${offsetBp}`;
    let w = this.windows.get(id);
    if (!w) {
      this.loader ??= planWindowLoader(this.plan(), (k) => {
        if (!this.deps.loadEpisode) throw new Error(`episode ${k} needs the data directory`);
        return this.deps.loadEpisode(k);
      });
      w = this.loader(key, offsetBp);
      this.windows.set(id, w);
    }
    return w;
  }

  /** The open round's market, blinded. */
  openWindow(): MarketWindow | null {
    const open = this.state.engine.open;
    return open ? this.window(open.episodeId, open.offsetBp) : null;
  }

  private panelFor(key: string): AgentPanel | null {
    if (/^(fictional|table):/.test(key) || !this.deps.loadEpisode) return null;
    try {
      return episodeAgentPanel(this.deps.loadEpisode(key));
    } catch {
      return null;
    }
  }

  // --- Timers ----------------------------------------------------------------------

  deadline(): number | null {
    const s = this.state;
    if (s.durationMs === null || s.pausedRemainingMs !== null) return null;
    return s.phaseAt + s.durationMs;
  }

  private arm(): void {
    if (this.timer !== null) this.deps.clock.clearTimeout(this.timer);
    this.timer = null;
    const end = this.deadline();
    if (end === null || this.state.phase === "lobby" || this.state.phase === "final") return;
    const phaseKey = `${this.state.round}:${this.state.phase}:${this.state.phaseAt}`;
    this.timer = this.deps.clock.setTimeout(() => {
      this.timer = null;
      // A timer outlived by a phase change (next, pause, extend) does nothing.
      if (`${this.state.round}:${this.state.phase}:${this.state.phaseAt}` === phaseKey) this.advance();
    }, end + this.graceMs() - this.deps.clock.now());
  }

  /** The grace after a deadline; a sped-up room keeps it under half its phase. */
  graceMs(): number {
    const d = this.state.durationMs ?? 0;
    return this.state.timeScale < 1 ? Math.min(LOCK_GRACE_MS, Math.floor(d / 2)) : LOCK_GRACE_MS;
  }

  private durationFor(phase: Phase): number | null {
    const t = this.plan().params.timersSeconds;
    const seconds: Partial<Record<Phase, number>> = {
      briefing: t.briefing,
      privateForecast: t.privateForecast,
      huddle: t.huddle,
      auctionBidding: t.auctionBidding,
      trading: t.trading,
      forecast: t.forecast,
      debrief: t.debrief,
    };
    const x = seconds[phase];
    if (x === undefined) return null;
    const ms = Math.round(x * 1000 * this.state.timeScale);
    // A sped-up room (tests, headless runs) still gives clients time to answer each phase.
    return this.state.timeScale < 1 ? Math.max(MIN_SCALED_PHASE_MS, ms) : ms;
  }

  private startPhase(phase: Phase, round = this.state.round): void {
    this.commit([{ type: "phase.started", round, phase, durationMs: this.durationFor(phase) }]);
    this.arm();
  }

  // --- Phase machine ------------------------------------------------------------------

  /** The last phase change that failed, shown to the facilitator; cleared by the next one that works. */
  fault: string | null = null;

  /**
   * Move to the next phase. If anything fails, the room pauses where it is
   * and reports the fault, so one room's error never stops the server;
   * resuming retries, and every step is safe to retry.
   */
  private advance(): void {
    try {
      this.step();
      this.fault = null;
    } catch (err) {
      this.fault = err instanceof Error ? err.message : String(err);
      this.deps.onError?.(err, this);
      if (this.state.pausedRemainingMs === null && this.state.phase !== "lobby" && this.state.phase !== "final") {
        this.commit([{ type: "phase.paused", remainingMs: 0 }]);
      }
      this.arm();
    }
  }

  private step(): void {
    const s = this.state;
    switch (s.phase) {
      case "lobby":
      case "final":
        return;
      case "briefing":
        return this.startPhase("privateForecast");
      case "privateForecast":
        return this.startPhase("huddle");
      case "huddle":
        return this.startPhase(s.engine.open?.auction ? "auctionBidding" : "trading");
      case "auctionBidding":
        this.clearAuction();
        return this.startPhase("trading");
      case "trading":
        return this.startPhase("forecast");
      case "forecast":
        this.lockAndResolve();
        return this.startPhase("debrief");
      case "debrief":
        if (s.round < s.engine.rounds) return this.openRound(s.round + 1);
        return this.finish();
    }
  }

  private lastTenYearMoveBp(): number {
    return this.state.rounds[this.state.rounds.length - 1]?.tenYearMoveBp ?? 0;
  }

  private openRound(r: number): void {
    const s = this.state;
    const plan = this.plan();
    const rp = plan.rounds[r - 1]!;
    const key = sourceKey(rp, r);
    const raw = this.window(key, 0);
    let offsetBp = 0;
    if (isBlinded(rp)) {
      const minBillBp = Math.min(...raw.days.map((d) => d.curve["3m"])) / BP;
      offsetBp = drawCurveOffsetBp(createRng(`${s.engine.seed}:offset:${key}`), minBillBp);
    }
    const humanCapital = Object.values(s.engine.funds)
      .filter((f) => f.visible)
      .reduce((x, f) => x + Object.values(f.sleeves).reduce((a, b) => a + b.capital, 0), 0);
    const agentState = auctionMarketState(this.window(key, offsetBp), {
      lastTenYearChangeBp: this.lastTenYearMoveBp(),
      tags: rp.tags ?? [],
      panel: this.panelFor(key),
    });
    const heads: Record<string, string> = {};
    for (const [fundId, meta] of Object.entries(s.funds)) {
      if (meta.house === null) {
        // The next connected member who has not missed two rounds; failing that, anyone who has not.
        const present = (id: string) => (this.presence.get(id) ?? 0) > 0 && !this.absent(id);
        heads[fundId] = deskHeadFor(meta.deskOrder, r, meta.deskOrder.some(present) ? present : (id) => !this.absent(id));
      }
    }
    // A team member who missed two rounds in a row hands their share to the desk head (spec: Dropouts and late joins).
    const returns: NewRoomEvent[] = [];
    for (const [fundId, head] of Object.entries(heads)) {
      if (this.absent(head)) continue;
      const rec = s.engine.funds[fundId]!;
      for (const [id, sleeve] of Object.entries(rec.sleeves)) {
        if (id !== head && sleeve.capital > 0 && this.absent(id)) returns.push({ type: "capital.returned", round: r, fundId, from: id, to: head });
      }
    }
    this.commit([
      plannedRoundOpening(plan, r, { offsetBp, humanCapital, agentState }),
      { type: "desk.heads", round: r, heads },
      ...returns,
      { type: "phase.started", round: r, phase: "briefing", durationMs: this.durationFor("briefing") },
    ]);
    this.arm();
  }

  private clearAuction(): void {
    const s = this.state;
    const open = s.engine.open;
    if (!open?.auction || open.auction.cleared) return;
    const win = this.window(open.episodeId, open.offsetBp);
    const cleared = clearRoundAuction(s.engine, win);
    const humanBids = Object.values(open.auction.bids).flatMap((b) =>
      b.mode === "competitive" ? b.bids.map((x) => ({ fundId: b.fundId, yield: x.yield })) : [],
    );
    const flags: Flag[] = [];
    // One auction alone is informative only while the crowd is small (docs/CALIBRATION.md).
    if (new Set(humanBids.map((b) => b.fundId)).size <= AUCTION_CLUSTER_MAX_BIDDERS) {
      const plan = this.plan();
      const auctions = Math.max(1, plan.rounds.filter((x) => x.auction).length);
      flags.push(
        ...detectAuctionClusters(open.round, humanBids, cleared.whenIssued, {
          ...plan.params.surveillance.auction,
          alpha: plan.params.surveillance.falseFlagBudget / (2 * auctions),
        }),
      );
    }
    this.commit([cleared, ...this.newFlags(open.round, flags)]);
  }

  private lockAndResolve(): void {
    const s = this.state;
    const open = s.engine.open;
    if (!open) return;
    const win = this.window(open.episodeId, open.offsetBp);
    if (!open.locked) this.lock(open.round, win);
    const resolved = resolveLockedRound(s.engine, win);
    this.commit([resolved, ...this.newFlags(open.round, detectAccountIntegrity(this.connections()))]);
  }

  private lock(round: number, win: MarketWindow): void {
    const s = this.state;
    const start = windowStart(win);
    const open = { round };
    // Hidden house funds trade by rule at the lock.
    const rng = createRng(`${s.engine.seed}:round-${open.round}:house`);
    const house: NewRoomEvent[] = [];
    for (const [fundId, meta] of Object.entries(s.funds)) {
      if (meta.house === null) continue;
      const rec = s.engine.funds[fundId]!;
      for (const sleeve of Object.values(rec.sleeves)) {
        house.push({
          type: "allocation.submitted",
          round: open.round,
          fundId,
          memberId: sleeve.memberId,
          weights: houseFundTarget({
            role: rec.fund.role,
            strategy: meta.house,
            tenYearChangeBp: this.lastTenYearMoveBp(),
            slope2s10sBp: (start.curve["10y"] - start.curve["2y"]) / BP,
            curve: start.curve,
            capital: sleeve.capital,
            rng,
          }),
        });
      }
    }
    this.commit([...house, { type: "round.locked", round: open.round }]);
  }

  private connections() {
    return Object.values(this.state.players).flatMap((p) =>
      p.fundId ? p.devices.map((deviceId) => ({ playerId: p.playerId, token: p.tokenHash.slice(0, 12), deviceId, fundId: p.fundId!, rosterName: p.name })) : [],
    );
  }

  /** The pairwise monitors run once, over the whole session, as they were calibrated (docs/CALIBRATION.md). */
  private finish(): void {
    const s = this.state;
    const plan = this.plan();
    const budget = plan.params.surveillance.falseFlagBudget;
    const m = s.monitor;
    const flags: Flag[] = [
      ...detectMirrorPairs(m.vectorsByRound, { ...plan.params.surveillance.mirror, alpha: budget }),
      ...detectCopyTiming(m.submissionsByRound, s.engine.format, plan.params.surveillance.copy, budget),
    ];
    if (m.auctions.length >= 2) {
      const rings = detectAuctionRings(m.auctions, { ...plan.params.surveillance.auction, clusterBp: 0.1, fundsMin: 2, alpha: budget / 2 });
      flags.push(...rings.filter((g) => !s.engine.flags.some((f) => f.monitor === "auctionCluster" && g.subjects.every((x) => f.subjects.includes(x)))));
    }
    this.commit([...this.newFlags(s.round, flags), { type: "phase.started", round: s.round, phase: "final", durationMs: null }]);
    this.arm();
  }

  private newFlags(round: number, flags: readonly Flag[]): NewRoomEvent[] {
    const seen = new Set(this.state.engine.flags.map(flagKey));
    const out: NewRoomEvent[] = [];
    for (const f of flags) {
      const k = flagKey(f);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ type: "flag.raised", round, flag: f });
    }
    return out;
  }

  // --- Presence ----------------------------------------------------------------------

  connected(playerId: string, delta: 1 | -1): void {
    this.presence.set(playerId, Math.max(0, (this.presence.get(playerId) ?? 0) + delta));
  }

  isConnected(playerId: string): boolean {
    return (this.presence.get(playerId) ?? 0) > 0;
  }

  // --- Idempotent command wrapper ------------------------------------------------------

  /** Run a command once per client command id; a retry after a dropped ack gets the first answer. */
  once<T extends object>(who: string, cid: unknown, run: () => Result<T>): Result<T> {
    if (typeof cid !== "string" || cid.length === 0 || cid.length > 64) return run();
    const key = `${who}:${cid}`;
    const hit = this.recent.get(key);
    if (hit) return hit as Result<T>;
    const r = run();
    this.recent.set(key, r);
    if (this.recent.size > 20_000) this.recent.delete(this.recent.keys().next().value!);
    return r;
  }

  // --- Roster commands -------------------------------------------------------------------

  join(input: { name: unknown; deviceId: unknown; team?: unknown }): Result<{ playerId: string; token: string; teamCode: string | null }> {
    const s = this.state;
    if (s.registrationClosed) return fail("registration is closed");
    if (Object.values(s.players).filter((p) => p.status !== "rejected").length >= SESSION_LIMITS.maxPlayers) {
      return fail(`this room is full (${SESSION_LIMITS.maxPlayers.toLocaleString("en-US")} players)`);
    }
    const name = cleanName(input.name, 24);
    if (!name) return fail("enter a display name of 1 to 24 characters");
    const deviceId = cleanName(input.deviceId, 64);
    if (!deviceId) return fail("missing device id");
    const events: NewRoomEvent[] = [];
    let teamId: string | null = null;
    let teamCode: string | null = null;
    const team = input.team as { create?: unknown; code?: unknown } | undefined;
    if (team && typeof team === "object" && team.create !== undefined) {
      const teamName = cleanName(team.create, 32);
      if (!teamName) return fail("enter a team name of 1 to 32 characters");
      if (Object.values(s.teams).some((t) => t.name.toLowerCase() === teamName.toLowerCase())) return fail("that team name is taken");
      teamId = `T${Object.keys(s.teams).length + 1}`;
      do teamCode = randomCode(5);
      while (s.teamByCode[teamCode]);
      events.push({ type: "team.created", teamId, name: teamName, joinCode: teamCode });
    } else if (team && typeof team === "object" && team.code !== undefined) {
      const code = typeof team.code === "string" ? team.code.trim().toUpperCase() : "";
      teamId = own(s.teamByCode, code) ?? null;
      if (!teamId) return fail("no team has that code");
      const live = s.teams[teamId]!.memberIds.filter((id) => s.players[id]?.status !== "rejected");
      if (live.length >= MAX_TEAM_SIZE) return fail(`teams have at most ${MAX_TEAM_SIZE} members`);
      teamCode = code;
    }
    const playerId = `P${Object.keys(s.players).length + 1}`;
    const token = secret();
    events.push({ type: "player.joined", playerId, name, tokenHash: sha256(token), teamId });
    if (s.autoApprove) events.push({ type: "player.status", playerIds: [playerId], status: "approved" });
    events.push({ type: "device.seen", playerId, deviceId });
    this.commit(events);
    return { ok: true, playerId, token, teamCode };
  }

  /** Authenticate a player's connection; a new device is logged for the account-integrity monitor. */
  authenticate(token: unknown, deviceId: unknown): Result<{ playerId: string }> {
    if (typeof token !== "string") return fail("missing token");
    const playerId = own(this.state.tokenIndex, sha256(token));
    if (!playerId) return fail("unknown player token");
    const player = own(this.state.players, playerId);
    if (!player) return fail("unknown player token");
    if (player.status === "rejected") return fail("this entry was not approved");
    const device = cleanName(deviceId, 64);
    if (!device) return fail("missing device id");
    if (!player.devices.includes(device)) {
      // Before registration closes any device may join; after it, a second phone needs the facilitator.
      if (this.state.registrationClosed && player.devices.length > 0) {
        if (!player.pendingDevices.includes(device)) this.commit([{ type: "device.requested", playerId, deviceId: device }]);
        return fail(DEVICE_PENDING);
      }
      this.commit([{ type: "device.seen", playerId, deviceId: device }]);
    }
    return { ok: true, playerId };
  }

  checkKey(kind: "facilitator" | "host", key: unknown): boolean {
    if (typeof key !== "string" || key.length > 256) return false;
    const h = sha256(key);
    return sameHash(h, this.state.facilitatorKeyHash) || (kind === "host" && sameHash(h, this.state.hostKeyHash));
  }

  /** Accept the rules sheet's attestation; once is enough, and a repeat is a no-op. */
  attest(playerId: string): Result {
    const p = own(this.state.players, playerId);
    if (!p) return fail("unknown player");
    if (p.status === "rejected") return fail("this entry was not approved");
    if (!p.attested) this.commit([{ type: "player.attested", playerId }]);
    return { ok: true };
  }

  // --- Facilitator commands ----------------------------------------------------------------

  /** Post (or clear, with an empty text) a message on the shared monitor. */
  announce(text: unknown): Result {
    if (typeof text !== "string") return fail("text must be a string");
    const t = text.replace(/\s+/g, " ").trim();
    if (t.length > MAX_ANNOUNCEMENT) return fail(`a message has at most ${MAX_ANNOUNCEMENT} characters`);
    this.commit([{ type: "announcement.posted", text: t }]);
    return { ok: true };
  }

  /** Confirm the final standings for awards; held while any surveillance flag is unreviewed. */
  confirmAwards(): Result {
    const s = this.state;
    if (s.phase !== "final") return fail("awards are confirmed after the last round");
    const open = s.engine.flags.filter((_, i) => !s.flagReviews[i]).length;
    if (open > 0) return fail(`review the ${open} open ${open === 1 ? "flag" : "flags"} first`);
    if (s.awardsConfirmedAt !== null) return fail("awards are already confirmed");
    this.commit([{ type: "awards.confirmed" }]);
    return { ok: true };
  }

  reviewDevice(playerId: unknown, deviceId: unknown, approved: unknown): Result {
    const p = own(this.state.players, playerId);
    if (!p || typeof deviceId !== "string" || !p.pendingDevices.includes(deviceId)) return fail("no such device request");
    if (typeof approved !== "boolean") return fail("approved must be true or false");
    this.commit([{ type: "device.reviewed", playerId: p.playerId, deviceId, approved }]);
    return { ok: true };
  }

  setStatus(ids: unknown, status: "approved" | "rejected"): Result<{ count: number }> {
    if (this.state.registrationClosed) return fail("registration is closed");
    const all = ids === "pending" ? Object.values(this.state.players).filter((p) => p.status === "pending").map((p) => p.playerId) : ids;
    if (!Array.isArray(all) || !all.every((x) => own(this.state.players, x) !== undefined)) return fail("unknown player ids");
    if (all.length) this.commit([{ type: "player.status", playerIds: all as string[], status }]);
    return { ok: true, count: all.length };
  }

  /**
   * Close registration and run the draw (spec: Funds and roles). Approved
   * team members form a team fund; a team left with one approved member
   * plays solo. Pending players are left out.
   */
  closeRegistration(overrides: unknown = {}): Result<{ funds: number }> {
    const s = this.state;
    if (s.registrationClosed) return fail("registration is already closed");
    const approved = Object.values(s.players).filter((p) => p.status === "approved");
    const sizeErrors = checkSessionSize(approved.length);
    if (sizeErrors.length) return fail(sizeErrors.join("; "));
    const entries: RosterEntry[] = [];
    const names: Record<string, string> = {};
    for (const team of Object.values(s.teams)) {
      const members = team.memberIds.filter((id) => s.players[id]?.status === "approved");
      if (members.length >= 2) {
        entries.push({ entryId: team.teamId, memberIds: members });
        names[team.teamId] = team.name;
      }
    }
    const inTeam = new Set(entries.flatMap((e) => e.memberIds));
    for (const p of approved) {
      if (inTeam.has(p.playerId)) continue;
      entries.push({ entryId: `solo:${p.playerId}`, memberIds: [p.playerId] });
      names[`solo:${p.playerId}`] = p.name;
    }
    const ov: Record<string, DrawOverride> = {};
    if (overrides && typeof overrides === "object") {
      for (const [k, v] of Object.entries(overrides as Record<string, DrawOverride>)) {
        if (!entries.some((e) => e.entryId === k)) return fail(`override for unknown entry ${k}`);
        if (typeof v !== "object" || v === null) return fail(`override for ${k} must name a role or a tier`);
        const roles: Role[] = ["macro", "bank", "pension", "balanced"];
        if (v.role !== undefined && !roles.includes(v.role)) return fail(`unknown role ${String(v.role)}`);
        if (v.tier !== undefined && !["small", "mid", "large"].includes(v.tier)) return fail(`unknown tier ${String(v.tier)}`);
        ov[k] = { ...(v.role ? { role: v.role } : {}), ...(v.tier ? { tier: v.tier } : {}) };
      }
    }
    const drawn = drawRoster(entries, this.plan().params, s.engine.seed, ov);
    const events: NewRoomEvent[] = [{ type: "registration.closed", overrides: ov }];
    let houseN = 0;
    for (const f of drawn) {
      events.push({ type: "fund.registered", fundId: f.fundId, role: f.role, tier: f.tier, capital: f.capital, memberIds: f.memberIds, visible: f.visible });
      events.push({ type: "fund.entry", fundId: f.fundId, entryId: f.entryId, name: f.entryId ? names[f.entryId]! : `House ${++houseN}`, deskOrder: f.deskOrder, house: f.house });
    }
    this.commit(events);
    return { ok: true, funds: drawn.filter((f) => f.visible).length };
  }

  start(): Result {
    const s = this.state;
    if (!s.registrationClosed) return fail("close registration first");
    if (s.phase !== "lobby") return fail("the session has already started");
    try {
      this.openRound(1);
    } catch (err) {
      this.deps.onError?.(err, this);
      return fail(`round 1 could not open: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { ok: true };
  }

  /** End the current phase now. */
  next(): Result {
    if (this.state.phase === "lobby" || this.state.phase === "final") return fail("no phase is running");
    if (this.state.pausedRemainingMs !== null) return fail("resume the timer first");
    this.advance();
    return this.fault ? fail(`the phase could not end: ${this.fault}`) : { ok: true };
  }

  pause(): Result {
    const end = this.deadline();
    if (end === null || this.state.phase === "lobby" || this.state.phase === "final") return fail("no running timer to pause");
    this.commit([{ type: "phase.paused", remainingMs: Math.max(0, end - this.deps.clock.now()) }]);
    this.arm();
    return { ok: true };
  }

  resume(): Result {
    const left = this.state.pausedRemainingMs;
    if (left === null) return fail("the timer is not paused");
    this.commit([{ type: "phase.resumed", durationMs: left }]);
    this.arm();
    return { ok: true };
  }

  extend(seconds: unknown): Result {
    const end = this.deadline();
    if (typeof seconds !== "number" || !(seconds > 0) || seconds > 600) return fail("extend by 1 to 600 seconds");
    if (end === null) return fail("no running timer to extend");
    this.commit([{ type: "phase.resumed", durationMs: Math.max(0, end - this.deps.clock.now()) + Math.round(seconds * 1000 * this.state.timeScale) }]);
    this.arm();
    return { ok: true };
  }

  sanction(input: { fundIds?: unknown; kind?: unknown; rounds?: unknown; note?: unknown }): Result {
    const kinds = ["warning", "forfeit", "disqualify"] as const;
    const kind = kinds.find((k) => k === input.kind);
    if (!kind) return fail("kind must be warning, forfeit, or disqualify");
    const ids = input.fundIds;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((x) => own(this.state.engine.funds, x)?.visible === true)) return fail("unknown fund ids");
    const rounds = Array.isArray(input.rounds) ? input.rounds : [];
    if (!rounds.every((r) => Number.isInteger(r) && r >= 1 && r <= this.state.engine.rounds)) return fail("rounds out of range");
    if (kind === "forfeit" && rounds.length === 0) return fail("a forfeit names its rounds");
    const note = cleanName(input.note, 500);
    if (!note) return fail("a sanction needs a note");
    this.commit([{ type: "sanction.applied", fundIds: ids as string[], kind, rounds: rounds as number[], note }]);
    return { ok: true };
  }

  reviewFlag(input: { index?: unknown; outcome?: unknown; note?: unknown }): Result {
    const i = input.index;
    if (typeof i !== "number" || !Number.isInteger(i) || !this.state.engine.flags[i]) return fail("unknown flag");
    if (input.outcome !== "dismissed" && input.outcome !== "upheld") return fail("outcome must be dismissed or upheld");
    const note = cleanName(input.note, 500);
    if (!note) return fail("a review needs a note");
    this.commit([{ type: "flag.reviewed", index: i, outcome: input.outcome, note }]);
    return { ok: true };
  }

  // --- Player commands -----------------------------------------------------------------------

  /** The player's fund, if the player may act now in one of the given phases. */
  private seat(playerId: string, phases: readonly Phase[], deskHead = false): Result<{ fundId: string }> {
    const s = this.state;
    const p = own(s.players, playerId);
    if (!p || p.status !== "approved" || !p.fundId) return fail("you are not seated in a fund");
    if (!phases.includes(s.phase) || !s.engine.open || s.engine.open.locked) return fail(`not open now (phase: ${s.phase})`);
    if (s.pausedRemainingMs !== null) return fail("the timer is paused");
    if (deskHead && s.deskHeads[p.fundId] !== playerId) return fail("only this round's desk head can do that");
    return { ok: true, fundId: p.fundId };
  }

  submitAllocation(playerId: string, weights: unknown): Result {
    const seat = this.seat(playerId, ["trading"]);
    if (!seat.ok) return seat;
    const w = parseWeights(weights);
    if (!w) return fail("weights must be numbers");
    const rec = this.state.engine.funds[seat.fundId]!;
    const sleeve = rec.sleeves[playerId]!;
    const start = windowStart(this.openWindow()!);
    const check = checkAllocation(rec.fund.role, w, sleeve.capital, start.curve, stressMultiplier(start.vix));
    if (!check.ok) return fail(check.violations.join("; "));
    this.commit([{ type: "allocation.submitted", round: this.state.round, fundId: seat.fundId, memberId: playerId, weights: w }]);
    return { ok: true };
  }

  submitMemberForecast(playerId: string, lower: unknown, upper: unknown): Result {
    const seat = this.seat(playerId, ["privateForecast"]);
    if (!seat.ok) return seat;
    const f = parseInterval(lower, upper);
    if (!f) return fail("give a range with lower below upper, as decimal yields");
    this.commit([{ type: "forecast.submitted", round: this.state.round, fundId: seat.fundId, memberId: playerId, ...f }]);
    return { ok: true };
  }

  submitFundForecast(playerId: string, lower: unknown, upper: unknown): Result {
    const seat = this.seat(playerId, ["forecast"], true);
    if (!seat.ok) return seat;
    const f = parseInterval(lower, upper);
    if (!f) return fail("give a range with lower below upper, as decimal yields");
    this.commit([{ type: "forecast.submitted", round: this.state.round, fundId: seat.fundId, memberId: null, ...f }]);
    return { ok: true };
  }

  moveCapital(playerId: string, moves: unknown): Result {
    const seat = this.seat(playerId, ["huddle"], true);
    if (!seat.ok) return seat;
    if (!Array.isArray(moves) || moves.length === 0 || moves.length > 10) return fail("give 1 to 10 moves");
    const parsed: CapitalMove[] = [];
    for (const m of moves as Array<Record<string, unknown>>) {
      if (typeof m?.from !== "string" || typeof m.to !== "string" || typeof m.amount !== "number") return fail("each move needs from, to, and amount");
      parsed.push({ from: m.from, to: m.to, amount: m.amount });
    }
    const open = this.state.engine.open!;
    const check = validateCapitalMoves(this.state.engine.funds[seat.fundId]!.sleeves, open.moved[seat.fundId] ?? 0, parsed);
    if (!check.ok) return fail(check.violations.join("; "));
    this.commit([{ type: "capital.moved", round: this.state.round, fundId: seat.fundId, moves: parsed }]);
    return { ok: true };
  }

  tagBank(playerId: string, tag: unknown): Result {
    const seat = this.seat(playerId, ["huddle", "trading"], true);
    if (!seat.ok) return seat;
    if (this.state.engine.funds[seat.fundId]!.fund.role !== "bank") return fail("only banks tag AFS or HTM");
    if (tag !== "afs" && tag !== "htm") return fail("tag must be afs or htm");
    this.commit([{ type: "bank.tagged", round: this.state.round, fundId: seat.fundId, tag }]);
    return { ok: true };
  }

  submitBid(playerId: string, input: unknown): Result {
    const seat = this.seat(playerId, ["auctionBidding"], true);
    if (!seat.ok) return seat;
    const open = this.state.engine.open!;
    if (!open.auction) return fail("no auction this round");
    const b = input as { mode?: unknown; size?: unknown; bids?: unknown };
    let bid: PlayerAuctionBid;
    if (b?.mode === "noncompetitive" && typeof b.size === "number" && Number.isFinite(b.size)) {
      bid = { fundId: seat.fundId, mode: "noncompetitive", size: b.size };
    } else if (b?.mode === "competitive" && Array.isArray(b.bids)) {
      const bids = (b.bids as Array<Record<string, unknown>>).map((x) => ({ yield: Number(x?.yield), size: Number(x?.size) }));
      if (bids.some((x) => !Number.isFinite(x.yield) || !Number.isFinite(x.size))) return fail("each bid needs a yield and a size");
      bid = { fundId: seat.fundId, mode: "competitive", bids };
    } else return fail("a bid is competitive (bids) or non-competitive (size)");
    const rec = this.state.engine.funds[seat.fundId]!;
    const win = this.openWindow()!;
    const sleeves = Object.values(rec.sleeves);
    const largeFunds = Object.values(this.state.engine.funds).filter((f) => f.visible && f.fund.tier === "large").length;
    const ctx = {
      role: rec.fund.role,
      tier: rec.fund.tier,
      capital: sleeves.reduce((x, y) => x + y.capital, 0),
      holdings: weightedHoldings(sleeves),
      curve: windowStart(win).curve,
      whenIssued: whenIssuedFor(win),
      offering: open.auction.offering,
      largeFunds,
    };
    const check = validateAuctionBid(bid, ctx, roundAuctionRules(this.plan(), open.round));
    if (!check.ok) return fail(check.violations.join("; "));
    this.commit([{ type: "auction.bid.submitted", round: open.round, bid }]);
    return { ok: true };
  }

  assignAward(playerId: string, byMember: unknown): Result {
    const seat = this.seat(playerId, ["trading"], true);
    if (!seat.ok) return seat;
    const open = this.state.engine.open!;
    const award = open.auction?.cleared?.awards[seat.fundId] ?? 0;
    if (!(award > 0)) return fail("your fund has no award to assign");
    if (typeof byMember !== "object" || byMember === null) return fail("give an amount per member");
    const split: Record<string, number> = {};
    for (const [k, v] of Object.entries(byMember as Record<string, unknown>)) {
      if (typeof v !== "number" || !Number.isFinite(v)) return fail("amounts must be numbers");
      split[k] = v;
    }
    const rec = this.state.engine.funds[seat.fundId]!;
    const check = validateAssignment(rec.fund.role, award, split, rec.sleeves, windowStart(this.openWindow()!).curve);
    if (!check.ok) return fail(check.violations.join("; "));
    this.commit([{ type: "auction.assigned", round: open.round, fundId: seat.fundId, byMember: split }]);
    return { ok: true };
  }

  // --- Read helpers for the views ---------------------------------------------------------------

  /** Rounds after which the leaderboard is shown (it is always shown at the end). */
  leaderboardRounds(): number[] {
    const p = this.plan().params.leaderboardAfterRounds;
    return p === "auto" ? autoLeaderboardRounds(this.state.engine.rounds) : [...p];
  }

  leaderboardVisible(): boolean {
    const s = this.state;
    if (s.phase === "final") return true;
    return s.phase === "debrief" && this.leaderboardRounds().includes(s.round);
  }

  /** Phase lengths in seconds as this room runs them (time scale applied). */
  phaseSeconds(): Record<string, number> {
    const t = this.plan().params.timersSeconds as Record<string, number>;
    return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v * this.state.timeScale * 10) / 10]));
  }

  endTenYear(): number | null {
    const w = this.openWindow();
    return w ? windowEnd(w).curve["10y"] : null;
  }
}
