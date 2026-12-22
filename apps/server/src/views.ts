import {
  benchmarkWeights,
  createRng,
  type EntrantScore,
  leaderboard,
  MANDATES,
  scoresFromState,
  type SleeveWeights,
  stressMultiplier,
  whenIssuedFor,
  windowStart,
} from "@stop-out/engine";
import type { Room, RoundRecord } from "./room.ts";

/**
 * What each audience may see (spec: Anti-collusion, Facilitator console).
 * Players see their own fund and a blinded market with no dates; the host
 * and spectators see aggregates; the facilitator sees the roster, flags,
 * and positions only once a round is locked. The episode and its yield
 * offset stay hidden from everyone until the final reveal.
 */

export interface Standing {
  fundId: string;
  name: string;
  role: string;
  tier: string;
  rank: number;
  percentile: number;
  total: number;
  roundPoints: number;
  riskAdjustedPoints: number;
  forecastPoints: number;
  penaltyPoints: number;
  eligible: boolean;
}

/** Ranked visible funds after the resolved rounds, with the award tie-breaks; null before round 1 resolves. */
export function computeStandings(room: Room): Standing[] | null {
  const s = room.state;
  if (s.engine.history.length === 0) return null;
  const scores = scoresFromState(s.engine);
  const eligible = new Map(scores.map((x) => [x.id, x.eligible]));
  const rng = createRng(`${s.engine.seed}:tie-break`);
  const extras: Record<string, { maxDrawdown: number; draw: number }> = {};
  for (const id of Object.keys(s.engine.funds).sort()) {
    extras[id] = { maxDrawdown: Math.max(0, ...s.rounds.map((r) => r.results[id]?.drawdown ?? 0)), draw: rng.next() };
  }
  const ordered: EntrantScore[] = leaderboard(scores, extras);
  const n = ordered.length;
  return ordered.map((x, i) => {
    const f = s.engine.funds[x.id]!.fund;
    return {
      fundId: x.id,
      name: s.funds[x.id]?.name ?? x.id,
      role: f.role,
      tier: f.tier,
      rank: i + 1,
      percentile: n > 1 ? 1 - i / (n - 1) : 1,
      total: x.total,
      roundPoints: x.roundPoints,
      riskAdjustedPoints: x.riskAdjustedPoints,
      forecastPoints: x.forecastPoints,
      penaltyPoints: x.penaltyPoints,
      eligible: eligible.get(x.id) ?? false,
    };
  });
}

function roomHeader(room: Room, now: number) {
  const s = room.state;
  const plan = s.engine.plan;
  return {
    code: s.roomCode,
    name: plan?.name ?? "",
    format: s.engine.format,
    round: s.round,
    rounds: s.engine.rounds,
    phase: s.phase,
    endsAt: room.deadline(),
    pausedRemainingMs: s.pausedRemainingMs,
    serverNow: now,
    registrationOpen: !s.registrationClosed,
    seq: s.seq,
  };
}

/** The open round's market as players see it: blinded levels, no dates, no tags. */
function marketView(room: Room) {
  const s = room.state;
  const open = s.engine.open;
  const w = room.openWindow();
  if (!open || !w) return null;
  const start = windowStart(w);
  const rp = room.plan().rounds[open.round - 1];
  return {
    round: open.round,
    curve: start.curve,
    vix: start.vix,
    stress: stressMultiplier(start.vix),
    dtYears: w.dtYears,
    tradingDays: w.days.length,
    briefing: rp?.briefing ?? null,
    finalRound: open.finalRound,
    auction: open.auction
      ? {
          offering: open.auction.offering,
          whenIssued: whenIssuedFor(w),
          // Large funds share the dealer obligation with the house dealers, so they need the count.
          largeFunds: Object.values(s.engine.funds).filter((f) => f.visible && f.fund.tier === "large").length,
        }
      : null,
  };
}

function roundSummary(r: RoundRecord | undefined, reveal: boolean) {
  if (!r) return null;
  return {
    round: r.round,
    path10y: r.path10y,
    tenYearMoveBp: r.tenYearMoveBp,
    peakVix: r.peakVix,
    positioning: r.positioning,
    auction: r.auction ? { offering: r.auction.offering, whenIssued: r.auction.whenIssued, stopOut: r.auction.stopOut, bidToCover: r.auction.bidToCover, tailBp: r.auction.tailBp, bidders: r.auction.bidders } : null,
    penalties: Object.values(r.results).reduce(
      (acc, x) => ({
        drawdownStops: acc.drawdownStops + x.penalties.drawdownStops,
        marginShortfalls: acc.marginShortfalls + x.penalties.marginShortfalls,
        blowUps: acc.blowUps + x.penalties.blowUps,
      }),
      { drawdownStops: 0, marginShortfalls: 0, blowUps: 0 },
    ),
    ...(reveal ? { episodeId: r.episodeId, offsetBp: r.offsetBp } : {}),
  };
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const v = [...xs].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
};

const AFTER_PRIVATE = new Set(["huddle", "auctionBidding", "trading", "forecast", "debrief"]);
const AFTER_CLEARING = new Set(["trading", "forecast", "debrief"]);

export function playerView(room: Room, playerId: string, standings: Standing[] | null, now: number) {
  const s = room.state;
  const p = s.players[playerId];
  if (!p) return null;
  const team = p.teamId ? s.teams[p.teamId] : null;
  const base = {
    kind: "player" as const,
    room: roomHeader(room, now),
    me: { playerId, name: p.name, status: p.status, team: team ? { name: team.name, joinCode: team.joinCode } : null, fundId: p.fundId },
  };
  const fundId = p.fundId;
  const rec = fundId ? s.engine.funds[fundId] : undefined;
  if (!fundId || !rec) return { ...base, fund: null, market: null, inputs: null, auction: null, lastResult: null, standing: null, final: null };

  const open = s.engine.open;
  const thisRound = open && open.round === s.round;
  const deskHead = s.deskHeads[fundId] ?? null;
  const mandate = MANDATES[rec.fund.role];
  const members = Object.values(rec.sleeves).map((x) => ({
    playerId: x.memberId,
    name: s.players[x.memberId]?.name ?? x.memberId,
    capital: x.capital,
    weights: x.weights,
    halfCapital: x.halfCapital,
    draft: thisRound ? (open.allocations[fundId]?.[x.memberId] ?? null) : null,
    connected: room.isConnected(x.memberId),
  }));
  const teamForecasts =
    thisRound && AFTER_PRIVATE.has(s.phase)
      ? members.flatMap((m) => {
          const f = s.memberForecasts[m.playerId];
          return f ? [{ name: m.name, ...f }] : [];
        })
      : [];
  const cleared = thisRound ? open.auction?.cleared : null;
  const award = cleared?.awards[fundId] ?? 0;
  const last = s.rounds[s.rounds.length - 1];
  const lastMine = last?.results[fundId];
  const mine = standings?.find((x) => x.fundId === fundId);
  const showStanding = room.leaderboardVisible() && mine;

  return {
    ...base,
    fund: {
      fundId,
      name: s.funds[fundId]?.name ?? fundId,
      role: rec.fund.role,
      tier: rec.fund.tier,
      capital: members.reduce((x, m) => x + m.capital, 0),
      index: rec.fund.index,
      peak: rec.fund.peak,
      deskHead: deskHead ? { playerId: deskHead, name: s.players[deskHead]?.name ?? deskHead } : null,
      iAmDeskHead: deskHead === playerId,
      members,
      mandate: { tau: mandate.tau, benchmark: benchmarkWeights(rec.fund.role) },
      movedThisRound: thisRound ? (open.moved[fundId] ?? 0) : 0,
      bankTag: thisRound && rec.fund.role === "bank" ? (open.tags[fundId] ?? "afs") : null,
    },
    market: marketView(room),
    inputs: thisRound
      ? {
          memberForecast: s.memberForecasts[playerId] ?? null,
          teamForecasts,
          teamMedian: teamForecasts.length ? { lower: median(teamForecasts.map((f) => f.lower)), upper: median(teamForecasts.map((f) => f.upper)) } : null,
          fundForecast: open.forecasts[fundId] ?? null,
          bid: open.auction?.bids[fundId] ?? null,
          assignment: open.auction?.assignments[fundId] ?? null,
        }
      : null,
    auction:
      thisRound && cleared && AFTER_CLEARING.has(s.phase)
        ? (() => {
            const a = s.monitor.auctions.find((x) => x.round === open.round);
            return { stopOut: cleared.stopOut, whenIssued: a?.whenIssued ?? null, bidToCover: a?.bidToCover ?? null, tailBp: a?.tailBp ?? null, fundAward: award };
          })()
        : null,
    lastResult:
      last && lastMine
        ? {
            round: last.round,
            fundReturn: lastMine.fundReturn,
            normalizedExcess: lastMine.normalizedExcess,
            pnlUsd: lastMine.capitalEnd - lastMine.capitalStart,
            penalties: lastMine.penalties,
            penaltyPoints: lastMine.penaltyPoints,
            forecastIntervalScore: lastMine.forecastIntervalScore,
            market: roundSummary(last, false),
          }
        : null,
    standing: showStanding ? { rank: mine.rank, of: standings!.length, percentile: mine.percentile, total: mine.total } : null,
    final: s.phase === "final" ? { rounds: s.rounds.map((r) => roundSummary(r, true)), standing: mine ?? null } : null,
  };
}

function counts(room: Room) {
  const s = room.state;
  const open = s.engine.open;
  const visible = Object.entries(s.engine.funds).filter(([, f]) => f.visible);
  const players = Object.values(s.players);
  return {
    players: { joined: players.length, approved: players.filter((p) => p.status === "approved").length, pending: players.filter((p) => p.status === "pending").length },
    funds: visible.length,
    submissions:
      open && open.round === s.round
        ? {
            allocations: visible.filter(([id]) => open.allocations[id] && Object.keys(open.allocations[id]!).length > 0).length,
            fundForecasts: visible.filter(([id]) => open.forecasts[id]).length,
            memberForecasts: Object.keys(s.memberForecasts).length,
            bids: open.auction ? Object.keys(open.auction.bids).length : 0,
          }
        : null,
  };
}

/** Top 20 plus the distribution of totals, as the shared monitor shows (spec: Scaling). */
function board(standings: Standing[] | null) {
  if (!standings) return null;
  const totals = standings.map((x) => x.total);
  const lo = Math.min(...totals);
  const hi = Math.max(...totals);
  const bins = 10;
  const width = (hi - lo) / bins || 1;
  const histogram = Array.from({ length: bins }, (_, i) => ({ from: lo + i * width, to: lo + (i + 1) * width, funds: 0 }));
  for (const t of totals) histogram[Math.min(bins - 1, Math.floor((t - lo) / width))]!.funds += 1;
  return { top: standings.slice(0, 20).map(({ fundId: _id, ...rest }) => rest), funds: standings.length, histogram };
}

export function hostView(room: Room, standings: Standing[] | null, now: number) {
  const s = room.state;
  const showBoard = room.leaderboardVisible();
  return {
    kind: "host" as const,
    room: roomHeader(room, now),
    counts: counts(room),
    market: (() => {
      const m = marketView(room);
      return m ? { round: m.round, tenYear: m.curve["10y"], vix: m.vix, briefing: m.briefing, auction: m.auction } : null;
    })(),
    lastRound: s.phase === "debrief" || s.phase === "final" ? roundSummary(s.rounds[s.rounds.length - 1], s.phase === "final") : null,
    leaderboard: showBoard ? board(standings) : null,
    final: s.phase === "final" ? { rounds: s.rounds.map((r) => roundSummary(r, true)) } : null,
  };
}

export function facilitatorView(room: Room, standings: Standing[] | null, now: number) {
  const s = room.state;
  const open = s.engine.open;
  const locked = !!open?.locked;
  const positions = (fundId: string): Record<string, SleeveWeights> => {
    const rec = s.engine.funds[fundId]!;
    if (open && locked) return Object.fromEntries(Object.values(rec.sleeves).map((x) => [x.memberId, open.allocations[fundId]?.[x.memberId] ?? x.weights]));
    // Before the lock only last round's (drifted) positions are shown, never this round's drafts.
    return Object.fromEntries(Object.values(rec.sleeves).map((x) => [x.memberId, x.weights]));
  };
  return {
    ...hostView(room, standings, now),
    kind: "facilitator" as const,
    players: Object.values(s.players).map((p) => ({
      playerId: p.playerId,
      name: p.name,
      status: p.status,
      team: p.teamId ? (s.teams[p.teamId]?.name ?? null) : null,
      fundId: p.fundId,
      devices: p.devices.length,
      connected: room.isConnected(p.playerId),
    })),
    teams: Object.values(s.teams).map((t) => ({ teamId: t.teamId, name: t.name, members: t.memberIds.length })),
    funds: Object.entries(s.engine.funds).map(([fundId, rec]) => ({
      fundId,
      name: s.funds[fundId]?.name ?? fundId,
      role: rec.fund.role,
      tier: rec.fund.tier,
      visible: rec.visible,
      house: s.funds[fundId]?.house ?? null,
      capital: Object.values(rec.sleeves).reduce((x, y) => x + y.capital, 0),
      deskHead: s.deskHeads[fundId] ?? null,
      submitted: !!(open && open.round === s.round && open.allocations[fundId]),
      positions: positions(fundId),
    })),
    auctionBook:
      open?.auction?.cleared && open.round === s.round
        ? Object.values(open.auction.bids).map((b) => ({ ...b, award: open.auction!.cleared!.awards[b.fundId] ?? 0 }))
        : null,
    flags: s.engine.flags.map((f, index) => ({ index, ...f, review: s.flagReviews[index] ?? null })),
    openFlags: s.engine.flags.filter((_, i) => !s.flagReviews[i]).length,
    fault: room.fault,
    standings: standings,
  };
}
