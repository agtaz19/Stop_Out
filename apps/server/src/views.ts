import {
  type Role,
  type Tier,
  activeDrawdownLimit,
  AUCTION_RULES,
  benchmarkWeights,
  classForTier,
  proRataAssignment,
  roundAuctionRules,
  roundCosts,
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
  role: Role;
  tier: Tier;
  rank: number;
  percentile: number;
  total: number;
  roundPoints: number;
  riskAdjustedPoints: number;
  forecastPoints: number;
  penaltyPoints: number;
  eligible: boolean;
  /** Every member missed two rounds in a row at some point: ranked, but not eligible for awards. */
  inactive: boolean;
  /** Penalties across the session, for the leaderboard's penalty column. */
  penalties: { drawdownStops: number; marginShortfalls: number; marginShortfallPoints: number; blowUps: number };
  solo: boolean;
  relaunched: boolean;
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
    const pen = { drawdownStops: 0, marginShortfalls: 0, marginShortfallPoints: 0, blowUps: 0 };
    for (const r of s.rounds) {
      const p = r.results[x.id]?.penalties;
      if (!p) continue;
      pen.drawdownStops += p.drawdownStops;
      pen.marginShortfalls += p.marginShortfalls;
      pen.marginShortfallPoints += p.marginShortfallPoints;
      pen.blowUps += p.blowUps;
    }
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
      eligible: (eligible.get(x.id) ?? false) && !s.inactiveFunds.includes(x.id),
      inactive: s.inactiveFunds.includes(x.id),
      penalties: pen,
      solo: s.funds[x.id]?.entryId?.startsWith("solo:") ?? false,
      relaunched: pen.blowUps > 0,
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
    phaseSeconds: room.phaseSeconds(),
    leaderboardRounds: room.leaderboardRounds(),
    auctionRounds: room.plan().rounds.flatMap((r, i) => (r.auction ? [i + 1] : [])),
  };
}

// Parts of a view that are the same for every player and fixed once made are built once, not once per phone.
const marketCache = new WeakMap<Room, { key: string; value: ReturnType<typeof buildMarketView> }>();
const summaryCache = new WeakMap<RoundRecord, Map<string, ReturnType<typeof buildRoundSummary>>>();

/** The open round's market as players see it: blinded levels, no dates, no tags. */
function marketView(room: Room) {
  const open = room.state.engine.open;
  const key = open ? `${open.round}|${open.episodeId}|${open.offsetBp}` : "";
  const hit = marketCache.get(room);
  if (hit && hit.key === key) return hit.value;
  const value = buildMarketView(room);
  marketCache.set(room, { key, value });
  return value;
}

function buildMarketView(room: Room) {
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
    /** This round's cost parameters, so phones estimate trading costs exactly as the engine charges them. */
    costs: (({ halfSpreadBp, liquidityUsd, etaBp, repoSpreadBp, repoHaircut }) => ({ halfSpreadBp, liquidityUsd, etaBp, repoSpreadBp, repoHaircut }))(roundCosts(room.plan(), open.round)),
    auction: open.auction
      ? {
          offering: open.auction.offering,
          whenIssued: whenIssuedFor(w),
          // Large funds share the dealer obligation with the house dealers, so they need the count.
          largeFunds: Object.values(s.engine.funds).filter((f) => f.visible && f.fund.tier === "large").length,
          /** This round's rules, so phones check bids with the same function the server uses. */
          rules: roundAuctionRules(room.plan(), open.round),
        }
      : null,
  };
}

/** The open round's auction result, once cleared (TreasuryDirect layout on the monitor). */
function auctionResult(room: Room) {
  const s = room.state;
  const open = s.engine.open;
  if (!open || open.round !== s.round || !open.auction?.cleared || !AFTER_CLEARING.has(s.phase)) return null;
  const a = s.monitor.auctions.find((x) => x.round === open.round);
  if (!a) return null;
  return {
    round: a.round,
    offering: a.offering,
    whenIssued: a.whenIssued,
    stopOut: a.stopOut,
    tailBp: a.tailBp,
    bidToCover: a.bidToCover,
    allottedAtHigh: a.allottedAtHigh,
    accepted: a.accepted,
    tendered: a.bidToCover * a.accepted,
    shares: a.shares,
    tailImpactBp: open.auction.cleared.tailImpactBp,
  };
}

function roundSummary(r: RoundRecord | undefined, reveal: boolean, debrief: string | null = null) {
  if (!r) return null;
  let byKey = summaryCache.get(r);
  if (!byKey) summaryCache.set(r, (byKey = new Map()));
  const key = `${reveal}|${debrief ?? ""}`;
  let value = byKey.get(key);
  if (!value) byKey.set(key, (value = buildRoundSummary(r, reveal, debrief)));
  return value;
}

function buildRoundSummary(r: RoundRecord, reveal: boolean, debrief: string | null) {
  return {
    round: r.round,
    path10y: r.path10y,
    tenYearMoveBp: r.tenYearMoveBp,
    peakVix: r.peakVix,
    positioning: r.positioning,
    auction: r.auction ? { offering: r.auction.offering, whenIssued: r.auction.whenIssued, stopOut: r.auction.stopOut, bidToCover: r.auction.bidToCover, tailBp: r.auction.tailBp, bidders: r.auction.bidders } : null,
    startCurve: r.startCurve,
    endCurve: r.endCurve,
    vixStart: r.vixStart,
    room: r.room,
    debrief,
    margin: Object.values(r.results).reduce(
      (acc, x) => {
        const m = x.detail?.margin;
        if (m && m.variationMargin > 0) acc[m.met ? "met" : "shortfalls"] += 1;
        return acc;
      },
      { met: 0, shortfalls: 0 },
    ),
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
    me: { playerId, name: p.name, status: p.status, attested: p.attested, missedRounds: s.missed[playerId] ?? 0, team: team ? { name: team.name, joinCode: team.joinCode } : null, fundId: p.fundId },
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
    activeIndex: x.activeIndex,
    activePeak: x.activePeak,
    draft: thisRound ? (open.allocations[fundId]?.[x.memberId] ?? null) : null,
    connected: room.isConnected(x.memberId),
    missedRounds: s.missed[x.memberId] ?? 0,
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
  const plan = room.plan();
  const order = s.funds[fundId]?.deskOrder ?? [];
  const deskOrder = order.map((id, i) => ({
    playerId: id,
    name: s.players[id]?.name ?? id,
    rounds: Array.from({ length: s.engine.rounds }, (_, r) => r + 1).filter((r) => (r - 1) % order.length === i),
  }));
  const myAssignment = (() => {
    if (!thisRound || !cleared || award <= 0) return 0;
    const split = open.auction?.assignments[fundId] ?? proRataAssignment(award, Object.values(rec.sleeves));
    return split[playerId] ?? 0;
  })();
  const lastDetail = lastMine?.detail ?? null;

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
      deskOrder,
      repoSpreadBp: roundCosts(plan, Math.max(1, s.round)).repoSpreadBp[rec.fund.tier],
      auctionClass: classForTier(rec.fund.tier),
      nonCompetitiveMax: AUCTION_RULES.nonCompetitiveMaxUsd,
      drawdownLimit: activeDrawdownLimit(rec.fund.role),
      solo: s.funds[fundId]?.entryId?.startsWith("solo:") ?? false,
    },
    market: marketView(room),
    inputs: thisRound
      ? {
          memberForecast: s.memberForecasts[playerId] ?? null,
          teamForecasts,
          teamMedian: teamForecasts.length ? { lower: median(teamForecasts.map((f) => f.lower))!, upper: median(teamForecasts.map((f) => f.upper))! } : null,
          fundForecast: open.forecasts[fundId] ?? null,
          bid: open.auction?.bids[fundId] ?? null,
          assignment: open.auction?.assignments[fundId] ?? null,
        }
      : null,
    auction:
      thisRound && cleared && AFTER_CLEARING.has(s.phase)
        ? (() => {
            const a = s.monitor.auctions.find((x) => x.round === open.round);
            return { stopOut: cleared.stopOut, whenIssued: a?.whenIssued ?? null, bidToCover: a?.bidToCover ?? null, tailBp: a?.tailBp ?? null, fundAward: award, myAward: myAssignment };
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
            benchmarkReturn: lastDetail?.benchmarkReturn ?? null,
            margin: lastDetail?.margin ?? null,
            bank: lastDetail?.bank ?? null,
            me: lastDetail?.members[playerId] ?? null,
            fundAward: last.auction?.awards[fundId] ?? 0,
            stopOut: last.auction?.stopOut ?? null,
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
    players: {
      joined: players.length,
      approved: players.filter((p) => p.status === "approved").length,
      pending: players.filter((p) => p.status === "pending").length,
      attested: players.filter((p) => p.attested && p.status !== "rejected").length,
    },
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
  return {
    top: standings.slice(0, 20).map(({ fundId: _id, eligible: _e, percentile: _p, ...rest }) => rest),
    funds: standings.length,
    histogram,
  };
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
      return m ? { round: m.round, curve: m.curve, vix: m.vix, stress: m.stress, tradingDays: m.tradingDays, briefing: m.briefing, auction: m.auction } : null;
    })(),
    auction: auctionResult(room),
    announcement: s.announcement,
    lastRound:
      s.phase === "debrief" || s.phase === "final"
        ? roundSummary(s.rounds[s.rounds.length - 1], s.phase === "final", room.plan().rounds[(s.rounds[s.rounds.length - 1]?.round ?? 1) - 1]?.debrief ?? null)
        : null,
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
      attested: p.attested,
      missedRounds: s.missed[p.playerId] ?? 0,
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
      members: Object.keys(rec.sleeves).length,
      submittedMembers: open && open.round === s.round ? Object.keys(open.allocations[fundId] ?? {}).length : 0,
      connectedMembers: Object.keys(rec.sleeves).filter((id) => room.isConnected(id)).length,
      relaunched: s.rounds.some((r) => (r.results[fundId]?.penalties.blowUps ?? 0) > 0),
      inactive: s.inactiveFunds.includes(fundId),
      openFlag: s.engine.flags.some((f, i) => !s.flagReviews[i] && f.subjects.includes(fundId)),
      deviceRequest: Object.keys(rec.sleeves).some((id) => (s.players[id]?.pendingDevices.length ?? 0) > 0),
      positions: positions(fundId),
    })),
    deviceRequests: Object.values(s.players).flatMap((p) =>
      p.pendingDevices.map((deviceId) => ({ playerId: p.playerId, name: p.name, fundId: p.fundId, fundName: p.fundId ? (s.funds[p.fundId]?.name ?? p.fundId) : null, deviceId })),
    ),
    lastLockAt: s.lastLockAt,
    awardsConfirmedAt: s.awardsConfirmedAt,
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

/** The view types the web client renders. */
export type PlayerView = NonNullable<ReturnType<typeof playerView>>;
export type HostView = ReturnType<typeof hostView>;
export type FacilitatorView = ReturnType<typeof facilitatorView>;
export type BoardEntry = NonNullable<HostView["leaderboard"]>["top"][number];
