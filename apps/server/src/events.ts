import type { DrawOverride, HouseStrategy, SessionEvent } from "@stop-out/engine";

/** The phases of a round (spec: Round loop), plus the lobby before round 1 and the final reveal. */
export type Phase = "lobby" | "briefing" | "privateForecast" | "huddle" | "auctionBidding" | "trading" | "forecast" | "debrief" | "final";

interface Base {
  seq: number;
  at: number;
}

/**
 * Events only the server needs: the roster, the draw's extras, phases and
 * timers, desk heads, and flag reviews. They share one log with the
 * engine's events, so a room is rebuilt from a single ordered stream.
 * Secrets are stored only as hashes.
 */
export type RoomOnlyEvent = Base &
  (
    | { type: "room.created"; roomCode: string; facilitatorKeyHash: string; hostKeyHash: string; autoApprove: boolean; timeScale: number }
    | { type: "team.created"; teamId: string; name: string; joinCode: string }
    | { type: "player.joined"; playerId: string; name: string; tokenHash: string; teamId: string | null }
    | { type: "player.status"; playerIds: string[]; status: "approved" | "rejected" }
    | { type: "device.seen"; playerId: string; deviceId: string }
    | { type: "player.attested"; playerId: string }
    | { type: "registration.closed"; overrides: Record<string, DrawOverride> }
    | { type: "fund.entry"; fundId: string; entryId: string | null; name: string; deskOrder: string[]; house: HouseStrategy | null }
    | { type: "desk.heads"; round: number; heads: Record<string, string> }
    | { type: "phase.started"; round: number; phase: Phase; durationMs: number | null }
    | { type: "phase.paused"; remainingMs: number }
    | { type: "phase.resumed"; durationMs: number }
    | { type: "flag.reviewed"; index: number; outcome: "dismissed" | "upheld"; note: string }
    | { type: "announcement.posted"; text: string }
    | { type: "awards.confirmed" }
    | { type: "device.requested"; playerId: string; deviceId: string }
    | { type: "device.reviewed"; playerId: string; deviceId: string; approved: boolean }
  );

export type RoomEvent = SessionEvent | RoomOnlyEvent;

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
export type NewRoomEvent = DistributiveOmit<RoomEvent, "seq" | "at">;

const ENGINE_TYPES = new Set<string>([
  "session.created",
  "fund.registered",
  "round.opened",
  "auction.bid.submitted",
  "auction.cleared",
  "auction.assigned",
  "capital.moved",
  "capital.returned",
  "allocation.submitted",
  "bank.tagged",
  "forecast.submitted",
  "round.locked",
  "round.resolved",
  "flag.raised",
  "sanction.applied",
]);

export const isEngineEvent = (e: RoomEvent): e is SessionEvent => ENGINE_TYPES.has(e.type);
