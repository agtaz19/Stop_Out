import { assignHouseFunds, type HouseStrategy, houseFundCount } from "../agents/houseFunds.ts";
import { createRng, type Rng } from "../core/rng.ts";
import type { Role } from "../roles/mandates.ts";
import type { Tier } from "../risk/limits.ts";
import type { SessionParams } from "../scenario/plan.ts";

/** One entry at registration close: a team of 2 to 5 players, or a solo player. */
export interface RosterEntry {
  entryId: string;
  /** Player ids, in join order. */
  memberIds: string[];
}

export interface DrawOverride {
  role?: Role;
  tier?: Tier;
}

export interface DrawnFund {
  fundId: string;
  /** The roster entry this fund belongs to; null for a hidden house fund. */
  entryId: string | null;
  role: Role;
  tier: Tier;
  capital: number;
  memberIds: string[];
  visible: boolean;
  /** Desk head rotation, cycled through round by round. */
  deskOrder: string[];
  house: HouseStrategy | null;
}

/** Roles in play by session size (spec: Scaling). */
export const rolesInPlay = (players: number): Role[] =>
  players < 13 ? ["macro", "balanced"] : players < 41 ? ["macro", "bank", "balanced"] : ["macro", "bank", "pension", "balanced"];

/** Log-uniform draw within a band, rounded to $1M. */
export function logUniformCapital(band: readonly [number, number], u: number): number {
  return Math.round(Math.exp(Math.log(band[0]) + u * (Math.log(band[1]) - Math.log(band[0]))) / 1e6) * 1e6;
}

/**
 * Whole-number quotas for `n` slots from a mix, by largest remainder, so a
 * 40/40/20 tier mix over 10 funds gives exactly 4, 4, and 2.
 */
export function quotas<K extends string>(mix: Readonly<Record<K, number>>, keys: readonly K[], n: number): Record<K, number> {
  const total = keys.reduce((s, k) => s + Math.max(0, mix[k] ?? 0), 0);
  const raw = keys.map((k) => (total > 0 ? (Math.max(0, mix[k] ?? 0) / total) * n : n / keys.length));
  const out = Object.fromEntries(keys.map((k, i) => [k, Math.floor(raw[i]!)])) as Record<K, number>;
  let left = n - keys.reduce((s, k) => s + out[k], 0);
  const order = keys.map((k, i) => ({ k, r: raw[i]! - Math.floor(raw[i]!) })).sort((a, b) => b.r - a.r);
  for (let i = 0; left > 0; i = (i + 1) % order.length, left -= 1) out[order[i]!.k] += 1;
  return out;
}

function shuffle<T>(xs: T[], rng: Rng): T[] {
  for (let i = xs.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng.next() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs;
}

/** Fill slots against quotas, after overrides have taken theirs, in a seeded random order. */
function dealAgainstQuotas<K extends string>(slots: number, quota: Record<K, number>, fixed: ReadonlyArray<K | undefined>, rng: Rng): K[] {
  const left = { ...quota };
  for (const f of fixed) if (f !== undefined) left[f] = Math.max(0, left[f] - 1);
  const pool: K[] = [];
  for (const [k, c] of Object.entries(left) as [K, number][]) for (let i = 0; i < c; i += 1) pool.push(k);
  shuffle(pool, rng);
  const keys = Object.keys(quota) as K[];
  let next = 0;
  return Array.from({ length: slots }, (_, i) => fixed[i] ?? pool[next++] ?? keys[Math.floor(rng.next() * keys.length)]!);
}

/**
 * The draw at registration close (spec: Funds and roles). Each entry gets a
 * role and a tier dealt against the plan's mixes as whole-number quotas, a
 * capital drawn log-uniform within its tier's band, and a random desk head
 * order. The facilitator's overrides are honored first and use up their
 * quota. Hidden house funds are added as the plan says. Seeded, so a replay
 * of the draw gives the same funds.
 */
export function drawRoster(
  entries: readonly RosterEntry[],
  params: SessionParams,
  seed: string,
  overrides: Readonly<Record<string, DrawOverride>> = {},
): DrawnFund[] {
  const rng = createRng(`${seed}:roster`);
  const players = entries.reduce((s, e) => s + e.memberIds.length, 0);
  const roles = rolesInPlay(players);
  const roleMix = Object.fromEntries(roles.map((r) => [r, params.roleMix[r]])) as Record<Role, number>;
  const tiers: Tier[] = ["small", "mid", "large"];

  const roleOf = dealAgainstQuotas(entries.length, quotas(roleMix, roles, entries.length), entries.map((e) => overrides[e.entryId]?.role), rng);
  const tierOf = dealAgainstQuotas(entries.length, quotas(params.tierMix, tiers, entries.length), entries.map((e) => overrides[e.entryId]?.tier), rng);

  const funds: DrawnFund[] = entries.map((e, i) => ({
    fundId: `F${i + 1}`,
    entryId: e.entryId,
    role: roleOf[i]!,
    tier: tierOf[i]!,
    capital: logUniformCapital(params.tierBandsUsd[tierOf[i]!], rng.next()),
    memberIds: [...e.memberIds],
    visible: true,
    deskOrder: shuffle([...e.memberIds], rng),
    house: null,
  }));

  const houseCount = params.houseFunds === "auto" ? houseFundCount(funds.length, players) : params.houseFunds;
  for (const [i, h] of assignHouseFunds(houseCount, roles, rng).entries()) {
    const fundId = `H${i + 1}`;
    funds.push({ fundId, entryId: null, role: h.role, tier: "mid", capital: 100e6, memberIds: [`${fundId}m1`], visible: false, deskOrder: [`${fundId}m1`], house: h.strategy });
  }
  return funds;
}

/** The desk head for a round: the rotation's turn, or the next present member if that one is absent. */
export function deskHeadFor(order: readonly string[], round: number, present: (playerId: string) => boolean): string {
  const n = order.length;
  const start = (round - 1) % n;
  for (let i = 0; i < n; i += 1) {
    const id = order[(start + i) % n]!;
    if (present(id)) return id;
  }
  return order[start]!;
}
