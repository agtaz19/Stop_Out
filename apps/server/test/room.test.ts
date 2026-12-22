import { resolvePlan, type SessionPlan } from "@stop-out/engine";
import { describe, expect, it } from "vitest";
import { fictionalPlan } from "../scripts/headless.ts";
import { ManualClock } from "../src/clock.ts";
import { LOCK_GRACE_MS, Room } from "../src/room.ts";
import { EventStore } from "../src/store.ts";
import { computeStandings, facilitatorView, hostView, playerView } from "../src/views.ts";

const SECOND = 1000;
const timers = { briefing: 45, privateForecast: 15, huddle: 60, auctionBidding: 60, trading: 120, forecast: 30, debrief: 90 };

function setup(opts: { players?: number; rounds?: number; plan?: SessionPlan; teams?: number[] } = {}) {
  const store = new EventStore(":memory:");
  const clock = new ManualClock();
  const deps = { store, clock };
  const plan = opts.plan ?? fictionalPlan(opts.players ?? 12, opts.rounds ?? 3, "room-test");
  const { room, facilitatorKey, hostKey } = Room.create(deps, { plan: resolvePlan(plan), seed: "room-test", autoApprove: true });
  const tokens: Record<string, string> = {};
  // Teams first (sizes from opts.teams), then solo players.
  let n = 0;
  for (const [t, size] of (opts.teams ?? []).entries()) {
    const lead = room.join({ name: `Team${t} A`, deviceId: `d${n}`, team: { create: `Team ${t}` } });
    if (!lead.ok) throw new Error(lead.error);
    tokens[lead.playerId] = lead.token;
    n += 1;
    for (let i = 1; i < size; i += 1) {
      const m = room.join({ name: `Team${t} ${i}`, deviceId: `d${n}`, team: { code: lead.teamCode } });
      if (!m.ok) throw new Error(m.error);
      tokens[m.playerId] = m.token;
      n += 1;
    }
  }
  while (n < (opts.players ?? 12)) {
    const p = room.join({ name: `Solo ${n}`, deviceId: `d${n}` });
    if (!p.ok) throw new Error(p.error);
    tokens[p.playerId] = p.token;
    n += 1;
  }
  return { store, clock, deps, room, facilitatorKey, hostKey, tokens };
}

describe("roster and draw", () => {
  it("forms team and solo funds, deals roles and tiers against quotas, and adds house funds", () => {
    const { room } = setup({ players: 20, teams: [3, 2, 4] });
    const r = room.closeRegistration();
    expect(r.ok).toBe(true);
    const funds = Object.values(room.state.engine.funds);
    const visible = funds.filter((f) => f.visible);
    // 3 teams + 11 solo players.
    expect(visible.length).toBe(14);
    expect(visible.map((f) => Object.keys(f.sleeves).length).sort((a, b) => b - a).slice(0, 3)).toEqual([4, 3, 2]);
    // 20 players: macro, bank, and balanced are in play.
    expect(new Set(visible.map((f) => f.fund.role))).toEqual(new Set(["macro", "bank", "balanced"]));
    // Tier quotas 40/40/20 over 14 funds by largest remainder: 6, 5, 3 in some order of the remainders.
    const tiers = visible.map((f) => f.fund.tier);
    expect(tiers.filter((t) => t === "large").length).toBe(3);
    expect(funds.length - visible.length).toBe(0); // 14 funds already reach 8, so no house funds
    expect(room.join({ name: "Late", deviceId: "late" }).ok).toBe(false);
  });

  it("adds hidden house funds in a small session and caps teams at five", () => {
    const { room } = setup({ players: 6, teams: [5] });
    const lead = Object.values(room.state.teams)[0]!;
    expect(room.join({ name: "Sixth", deviceId: "x", team: { code: lead.joinCode } }).ok).toBe(false);
    room.closeRegistration();
    const funds = Object.values(room.state.engine.funds);
    expect(funds.filter((f) => f.visible).length).toBe(2);
    expect(funds.length).toBe(8);
  });

  it("refuses to close below five approved players", () => {
    const { room } = setup({ players: 4 });
    const r = room.closeRegistration();
    expect(r.ok).toBe(false);
  });

  it("honors the facilitator's overrides", () => {
    const { room } = setup({ players: 12 });
    const entry = "solo:P1";
    expect(room.closeRegistration({ [entry]: { role: "macro", tier: "large" } }).ok).toBe(true);
    const f = room.state.engine.funds[room.state.players.P1!.fundId!]!;
    expect(f.fund.role).toBe("macro");
    expect(f.fund.tier).toBe("large");
  });
});

describe("phases and timers", () => {
  it("runs every phase on the server clock, with sealed bidding only in auction rounds", () => {
    const { room, clock } = setup({ players: 12, rounds: 3 });
    room.closeRegistration();
    expect(room.start().ok).toBe(true);
    const seen: string[] = [];
    let guard = 0;
    while (room.state.phase !== "final" && guard++ < 100) {
      seen.push(`${room.state.round}:${room.state.phase}`);
      clock.fireNext();
    }
    expect(room.state.phase).toBe("final");
    expect(room.state.engine.history.length).toBe(3);
    // 12 players: auctions in rounds 2 and 3 (autoAuctionRounds).
    const auctionRounds = seen.filter((x) => x.endsWith("auctionBidding")).map((x) => Number(x.split(":")[0]));
    expect(auctionRounds.length).toBe(2);
    expect(seen.filter((x) => x.startsWith("1:"))).toEqual(["1:briefing", "1:privateForecast", "1:huddle", "1:trading", "1:forecast", "1:debrief"]);
  });

  it("times each phase from the plan", () => {
    const { room, clock } = setup({ players: 12 });
    room.closeRegistration();
    const t0 = clock.now();
    room.start();
    expect(room.deadline()).toBe(t0 + timers.briefing * SECOND);
    // The bell rings at the deadline; the phase ends after the grace for entries in flight.
    clock.advance(timers.briefing * SECOND + LOCK_GRACE_MS - 1);
    expect(room.state.phase).toBe("briefing");
    clock.advance(1);
    expect(room.state.phase).toBe("privateForecast");
  });

  it("pauses, resumes, and extends the running timer", () => {
    const { room, clock } = setup({ players: 12 });
    room.closeRegistration();
    room.start();
    clock.advance(10 * SECOND);
    expect(room.pause().ok).toBe(true);
    clock.advance(600 * SECOND);
    expect(room.state.phase).toBe("briefing");
    expect(room.resume().ok).toBe(true);
    expect(room.deadline()).toBe(clock.now() + 35 * SECOND);
    expect(room.extend(20).ok).toBe(true);
    expect(room.deadline()).toBe(clock.now() + 55 * SECOND);
    clock.advance(55 * SECOND + LOCK_GRACE_MS);
    expect(room.state.phase).toBe("privateForecast");
  });

  it("lets the facilitator end a phase early", () => {
    const { room } = setup({ players: 12 });
    room.closeRegistration();
    room.start();
    expect(room.next().ok).toBe(true);
    expect(room.state.phase).toBe("privateForecast");
  });
});

/** Advance a started room to the given phase of the current round. */
function runTo(room: Room, clock: ManualClock, phase: string) {
  let guard = 0;
  while (room.state.phase !== phase && guard++ < 50) clock.fireNext();
}

describe("player inputs", () => {
  it("accepts inputs only in their phase, from the right player, within limits", () => {
    const { room, clock } = setup({ players: 12, teams: [3] });
    room.closeRegistration();
    room.start();
    const fundId = room.state.players.P1!.fundId!;
    const role = room.state.engine.funds[fundId]!.fund.role;
    const head = room.state.deskHeads[fundId]!;
    const other = ["P1", "P2", "P3"].find((p) => p !== head)!;
    const legal = role === "macro" ? { w10: 1 } : { equityFutures: 0.6, w10: 0.4 };

    expect(room.submitAllocation("P1", legal).ok).toBe(false); // briefing
    runTo(room, clock, "privateForecast");
    expect(room.submitMemberForecast("P1", 0.05, 0.04).ok).toBe(false); // lower above upper
    expect(room.submitMemberForecast("P1", 0.04, 0.05).ok).toBe(true);
    runTo(room, clock, "huddle");
    expect(room.moveCapital(other, [{ from: "P1", to: "P2", amount: 1e6 }]).ok).toBe(false); // not the desk head
    const capital = Object.values(room.state.engine.funds[fundId]!.sleeves).reduce((s, x) => s + x.capital, 0);
    expect(room.moveCapital(head, [{ from: "P1", to: "P2", amount: 0.25 * capital }]).ok).toBe(false); // over 20%
    expect(room.moveCapital(head, [{ from: "P1", to: "P2", amount: 0.1 * capital }]).ok).toBe(true);
    runTo(room, clock, "trading");
    expect(room.submitAllocation("P1", { w10: 50 }).ok).toBe(false); // malformed or beyond limits
    expect(room.submitAllocation("P1", legal).ok).toBe(true);
    runTo(room, clock, "forecast");
    expect(room.submitFundForecast(other, 0.03, 0.05).ok).toBe(false);
    expect(room.submitFundForecast(head, 0.03, 0.05).ok).toBe(true);
    runTo(room, clock, "debrief");
    expect(room.state.engine.history.length).toBe(1);
  });

  it("counts an allocation that lands after the bell but inside the grace", () => {
    const { room, clock, store } = setup({ players: 12 });
    room.closeRegistration();
    room.start();
    const fundId = room.state.players.P1!.fundId!;
    const role = room.state.engine.funds[fundId]!.fund.role;
    const first = role === "macro" ? { w10: 1 } : { equityFutures: 0.6, w10: 0.4 };
    const late = role === "macro" ? { w10: 0.5 } : { equityFutures: 0.5, w10: 0.3 };
    runTo(room, clock, "trading");
    expect(room.submitAllocation("P1", first).ok).toBe(true);
    clock.advance(room.deadline()! - clock.now() + LOCK_GRACE_MS / 2);
    expect(room.state.phase).toBe("trading");
    expect(room.submitAllocation("P1", late).ok).toBe(true);
    clock.advance(LOCK_GRACE_MS);
    expect(room.state.phase).toBe("forecast");
    expect(room.submitAllocation("P1", first).ok).toBe(false);
    runTo(room, clock, "debrief");
    const log = store.load(room.state.roomId);
    const lockAt = log.findIndex((e) => e.type === "round.locked");
    const mine = log.slice(0, lockAt).filter((e) => e.type === "allocation.submitted" && e.memberId === "P1");
    expect(mine.at(-1)).toMatchObject({ weights: { w10: late.w10 } });
  });

  it("does not apply a retried command twice", () => {
    const { room } = setup({ players: 12 });
    let calls = 0;
    const run = () => {
      calls += 1;
      return { ok: true as const };
    };
    room.once("P1", "c1", run);
    room.once("P1", "c1", run);
    room.once("P2", "c1", run);
    expect(calls).toBe(2);
  });
});

describe("what each screen sees", () => {
  it("shows a player only their own fund, a blinded market without dates, and no episode before the reveal", () => {
    const plan = fictionalPlan(12, 3, "views");
    const blinded = { ...plan, rounds: plan.rounds.map((r) => ({ ...r, blind: true })) };
    const { room, clock } = setup({ players: 12, plan: blinded });
    room.closeRegistration();
    room.start();
    runTo(room, clock, "trading");
    const v = playerView(room, "P1", null, clock.now())!;
    const text = JSON.stringify(v);
    const mine = room.state.players.P1!.fundId!;
    for (const id of Object.keys(room.state.engine.funds)) if (id !== mine) expect(text).not.toContain(`"${id}"`);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(text).not.toContain("fictional:round");
    expect(text).not.toContain("offsetBp");
    // The blinded curve is shifted from the plan's start curve.
    const planned = blinded.rounds[0]!.source.kind === "fictional" ? blinded.rounds[0]!.source.spec.startCurvePct["10y"] / 100 : 0;
    expect(Math.abs(v.market!.curve["10y"] - planned)).toBeGreaterThan(0.004);

    const host = JSON.stringify(hostView(room, null, clock.now()));
    expect(host).not.toContain("positions");
    expect(host).not.toContain("offsetBp");
  });

  it("shows team members each other's private forecasts only after the entry window", () => {
    const { room, clock } = setup({ players: 12, teams: [2] });
    room.closeRegistration();
    room.start();
    runTo(room, clock, "privateForecast");
    room.submitMemberForecast("P1", 0.04, 0.05);
    expect(playerView(room, "P2", null, clock.now())!.inputs!.teamForecasts).toEqual([]);
    runTo(room, clock, "huddle");
    expect(playerView(room, "P2", null, clock.now())!.inputs!.teamForecasts).toEqual([{ name: "Team0 A", lower: 0.04, upper: 0.05 }]);
  });

  it("shows the facilitator positions only from the lock", () => {
    const { room, clock } = setup({ players: 12 });
    room.closeRegistration();
    room.start();
    runTo(room, clock, "trading");
    const fundId = room.state.players.P1!.fundId!;
    const role = room.state.engine.funds[fundId]!.fund.role;
    room.submitAllocation("P1", role === "macro" ? { w10: 1.5 } : { equityFutures: 0.5, w10: 0.5 });
    const before = facilitatorView(room, null, clock.now()).funds.find((f) => f.fundId === fundId)!;
    expect(before.positions.P1!.w10).toBe(0);
    expect(before.submitted).toBe(true);
  });
});

describe("recovery", () => {
  it("rebuilds a room from its log mid-round, resumes its timer, and replays every result exactly", () => {
    const { room, clock, store, deps } = setup({ players: 12, rounds: 3 });
    room.closeRegistration();
    room.start();
    runTo(room, clock, "debrief");
    runTo(room, clock, "trading"); // round 2, mid-trading
    expect(room.state.round).toBe(2);
    const snapshot = JSON.stringify(room.state);
    const deadline = room.deadline();
    room.dispose();

    const back = Room.restore(deps, room.state.roomId, store.load(room.state.roomId));
    expect(JSON.stringify(back.state)).toBe(snapshot);
    expect(back.deadline()).toBe(deadline);
    let guard = 0;
    while (back.state.phase !== "final" && guard++ < 100) clock.fireNext();
    expect(back.state.engine.history.length).toBe(3);
    expect(back.replayCheck()).toEqual([]);
  });

  it("pauses with a fault instead of crashing when a round cannot be resolved", () => {
    const { room, clock } = setup({ players: 12 });
    room.closeRegistration();
    room.start();
    runTo(room, clock, "forecast");
    // Corrupt the market loader so resolution throws.
    (room as unknown as { window: () => never }).window = () => {
      throw new Error("market data unavailable");
    };
    clock.fireNext();
    expect(room.fault).toContain("market data unavailable");
    expect(room.state.phase).toBe("forecast");
    expect(room.state.pausedRemainingMs).toBe(0);
  });
});

describe("phase 5 additions", () => {
  it("asks the facilitator to approve a second phone once registration has closed", () => {
    const { room, tokens } = setup({ players: 12 });
    expect(room.authenticate(tokens.P1, "phone-a").ok).toBe(true);
    expect(room.authenticate(tokens.P1, "phone-b").ok).toBe(true); // before the close any device may join
    room.closeRegistration();
    const r = room.authenticate(tokens.P1, "phone-c");
    expect(r.ok).toBe(false);
    expect(room.state.players.P1!.pendingDevices).toEqual(["phone-c"]);
    expect(room.reviewDevice("P1", "phone-c", true).ok).toBe(true);
    expect(room.authenticate(tokens.P1, "phone-c").ok).toBe(true);
    expect(room.reviewDevice("P1", "phone-c", true).ok).toBe(false);
  });

  it("records the rules attestation once, keeps it across a restart, and counts it for the facilitator", () => {
    const { room, deps, store, clock } = setup({ players: 12 });
    expect(playerView(room, "P1", null, clock.now())!.me.attested).toBe(false);
    expect(room.attest("P1").ok).toBe(true);
    const seq = room.state.seq;
    expect(room.attest("P1").ok).toBe(true);
    expect(room.state.seq).toBe(seq); // a repeat logs nothing
    expect(playerView(room, "P1", null, clock.now())!.me.attested).toBe(true);
    expect(facilitatorView(room, null, clock.now()).players.filter((p) => p.attested)).toHaveLength(1);
    room.dispose();
    const back = Room.restore(deps, room.state.roomId, store.load(room.state.roomId));
    expect(back.state.players.P1!.attested).toBe(true);
    expect(back.attest("nobody").ok).toBe(false);
  });

  it("posts and clears a message on the shared monitor", () => {
    const { room, clock } = setup({ players: 12 });
    expect(room.announce("Two minutes to the leaderboard.").ok).toBe(true);
    expect(hostView(room, null, clock.now()).announcement?.text).toBe("Two minutes to the leaderboard.");
    expect(room.announce("x".repeat(201)).ok).toBe(false);
    room.announce("");
    expect(hostView(room, null, clock.now()).announcement).toBeNull();
  });

  it("records each round's curves, the room's positioning, P&L detail, and the auction's class shares", () => {
    const { room, clock } = setup({ players: 12, rounds: 3 });
    room.closeRegistration();
    room.start();
    let guard = 0;
    while (room.state.round < 2 || room.state.phase !== "trading") {
      clock.fireNext();
      if (guard++ > 100) throw new Error("stuck");
    }
    const host = hostView(room, null, clock.now());
    expect(host.auction).not.toBeNull();
    const shares = Object.values(host.auction!.shares).reduce((a, b) => a + b, 0);
    expect(shares).toBeCloseTo(1, 6);
    const r1 = room.state.rounds[0]!;
    expect(r1.endCurve["10y"] - r1.startCurve["10y"]).toBeCloseTo(r1.tenYearMoveBp * 1e-4, 6);
    const d = r1.room.duration;
    expect(d.longer + d.neutral + d.shorter).toBe(Object.values(room.state.engine.funds).filter((f) => f.visible).length);
    const any = Object.values(r1.results).find((x) => x.detail)!;
    expect(Object.keys(any.detail!.members).length).toBeGreaterThan(0);
    const me = playerView(room, "P1", null, clock.now())!;
    expect(me.lastResult?.me?.capitalBase).toBeGreaterThan(0);
    expect(me.fund!.deskOrder.flatMap((x) => x.rounds).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it("exports results and every auction bidder as CSV", async () => {
    const { resultsCsv, auctionsCsv } = await import("../src/exports.ts");
    const { computeStandings } = await import("../src/views.ts");
    const { room, clock } = setup({ players: 12, rounds: 3 });
    room.closeRegistration();
    room.start();
    let guard = 0;
    while (room.state.phase !== "final" && guard++ < 100) clock.fireNext();
    const results = resultsCsv(room, computeStandings(room));
    expect(results.split("\n")[0]).toContain("rank,fund,role");
    expect(results.trim().split("\n").length).toBe(1 + Object.values(room.state.engine.funds).filter((f) => f.visible).length);
    const auctions = auctionsCsv(room);
    expect(auctions).toContain("market agent");
    expect(auctions.trim().split("\n").length).toBeGreaterThan(2);
  });
});

describe("missed rounds", () => {
  /** Play rounds where only the listed players make an entry (a private forecast). */
  function playRounds(room: Room, clock: ManualClock, rounds: number, active: (round: number) => string[]) {
    for (let i = 0; i < rounds; i += 1) {
      runTo(room, clock, "privateForecast");
      for (const id of active(room.state.round)) expect(room.submitMemberForecast(id, 0.03, 0.05).ok).toBe(true);
      runTo(room, clock, "debrief");
    }
  }

  it("returns a team member's capital to the desk head after two missed rounds", () => {
    const { room, clock, store, deps } = setup({ players: 12, teams: [3], rounds: 4 });
    room.closeRegistration();
    room.start();
    const fundId = room.state.players.P1!.fundId!;
    playRounds(room, clock, 1, () => ["P1", "P3"]);
    expect(room.state.missed.P2).toBe(1);
    playRounds(room, clock, 1, () => ["P1", "P3"]);
    expect(room.state.missed.P2).toBe(2);
    const before = Object.fromEntries(Object.entries(room.state.engine.funds[fundId]!.sleeves).map(([id, x]) => [id, x.capital]));
    runTo(room, clock, "briefing"); // round 3 opens
    const head = room.state.deskHeads[fundId]!;
    expect(head).not.toBe("P2");
    const after = room.state.engine.funds[fundId]!.sleeves;
    expect(after.P2!.capital).toBe(0);
    expect(after[head]!.capital).toBeCloseTo(before[head]! + before.P2!, 6);
    expect(room.state.inactiveFunds).not.toContain(fundId);
    // The round resolves with an empty share, and P2 is back in once they make an entry.
    playRounds(room, clock, 1, () => ["P1", "P2", "P3"]);
    expect(room.fault).toBeNull();
    expect(room.state.engine.history.length).toBe(3);
    expect(room.state.missed.P2).toBe(0);
    expect(Number.isFinite(room.state.engine.funds[fundId]!.sleeves.P2!.capital)).toBe(true);
    expect(room.replayCheck()).toEqual([]);
    // Recovery rebuilds the same counts from the log.
    const again = Room.restore(deps, room.state.roomId, store.load(room.state.roomId));
    expect(again.state.missed).toEqual(room.state.missed);
    expect(again.state.engine.funds[fundId]!.sleeves.P2!.capital).toBe(room.state.engine.funds[fundId]!.sleeves.P2!.capital);
  });

  it("marks a fund inactive after two missed rounds; it stays ranked without award eligibility", () => {
    const { room, clock } = setup({ players: 12, rounds: 3 });
    room.closeRegistration();
    room.start();
    const everyone = Object.keys(room.state.players);
    // P1 plays round 1, then misses rounds 2 and 3.
    playRounds(room, clock, 1, () => everyone);
    playRounds(room, clock, 2, () => everyone.filter((id) => id !== "P1"));
    const fundId = room.state.players.P1!.fundId!;
    expect(room.state.inactiveFunds).toEqual([fundId]);
    const st = computeStandings(room)!;
    const mine = st.find((x) => x.fundId === fundId)!;
    expect(mine).toMatchObject({ inactive: true, eligible: false });
    expect(st.filter((x) => x.inactive)).toHaveLength(1);
    expect(playerView(room, "P1", st, clock.now())!.me.missedRounds).toBe(2);
  });
});

describe("CSV cells", () => {
  it("quotes separators and defuses formulas in typed names", async () => {
    const { resultsCsv } = await import("../src/exports.ts");
    const { room } = setup({ players: 12 });
    room.state.funds.F1 = { entryId: "solo:P1", name: '=HYPERLINK("x"), Inc', deskOrder: ["P1"], house: null };
    const row = resultsCsv(room, [
      { fundId: "F1", name: '=HYPERLINK("x"), Inc', role: "macro", tier: "mid", rank: 1, percentile: 1, total: 1, roundPoints: 1, riskAdjustedPoints: 0, forecastPoints: 0, penaltyPoints: 0, eligible: true, inactive: false, penalties: { drawdownStops: 0, marginShortfalls: 0, marginShortfallPoints: 0, blowUps: 0 }, solo: true, relaunched: false },
    ]).split("\n")[1]!;
    expect(row).toContain(`"'=HYPERLINK(""x""), Inc"`);
  });
});
