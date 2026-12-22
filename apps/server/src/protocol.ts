/**
 * The client protocol's shared types: what each screen receives and the
 * acknowledgment every command gets. The web client imports these as types
 * only, so no server code reaches a browser bundle.
 */
export type { BoardEntry, FacilitatorView, HostView, PlayerView, Standing } from "./views.ts";
export type { Phase } from "./events.ts";

export type Ack = { ok: true } & Record<string, unknown> | { ok: false; error: string };

export type Role = "player" | "host" | "spectator" | "facilitator";
