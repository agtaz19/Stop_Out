import type { Rng } from "../core/rng.ts";
import type { Curve } from "../pricing/curve.ts";
import type { SleeveWeights } from "../pricing/instruments.ts";
import { checkAllocation, type Role } from "../roles/mandates.ts";
import { NO_POSITIONS } from "../round/resolveFund.ts";

export type HouseStrategy = "benchmark" | "trend" | "carry";

/** Allocation that replicates each role's benchmark. */
export function benchmarkWeights(role: Role): SleeveWeights {
  switch (role) {
    case "macro":
      return { ...NO_POSITIONS };
    case "bank":
      return { ...NO_POSITIONS, w2: 0.7, w10: 0.3 };
    case "pension":
      return { ...NO_POSITIONS, w30: 1.0 };
    case "balanced":
      return { ...NO_POSITIONS, equityFutures: 0.6, w10: 0.4 };
  }
}

export interface HouseFundContext {
  role: Role;
  strategy: HouseStrategy;
  /** Last round's 10y change and the current 2s10s slope, in bp (both shift-invariant). */
  tenYearChangeBp: number;
  slope2s10sBp: number;
  curve: Curve;
  capital: number;
  rng: Rng;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/**
 * One house fund's target for the round (spec: Market agents, House funds).
 * Each follows one fixed strategy with seeded noise: hugging its benchmark,
 * following the trend in the 10y, or harvesting carry. A target that breaks
 * the role's limits falls back to the benchmark.
 */
export function houseFundTarget(ctx: HouseFundContext): SleeveWeights {
  const bench = benchmarkWeights(ctx.role);
  const noise = () => 0.05 * ctx.rng.normal();
  let w: SleeveWeights;

  if (ctx.strategy === "benchmark") {
    w = { ...bench };
    for (const k of Object.keys(w) as (keyof SleeveWeights)[]) if (w[k] !== 0) w[k] = w[k] + noise();
  } else if (ctx.strategy === "trend") {
    // Yields fell last round -> extend duration; yields rose -> shorten it.
    const tilt = clamp(-ctx.tenYearChangeBp / 50, -1, 1);
    switch (ctx.role) {
      case "macro":
        w = { ...NO_POSITIONS, w10: 1.5 * tilt + noise() };
        break;
      case "bank":
        w = { ...NO_POSITIONS, w2: 0.7 - 0.3 * tilt, w10: 0.3 + 0.3 * tilt };
        break;
      case "pension":
        w = { ...NO_POSITIONS, w30: 1.0 + 0.3 * tilt };
        break;
      case "balanced":
        w = { ...NO_POSITIONS, equityFutures: 0.6 - 0.15 * tilt, w10: 0.4 + 0.15 * tilt };
        break;
    }
  } else {
    // Carry: own duration when the curve slopes up, the front end when it is inverted.
    const upward = ctx.slope2s10sBp > 0;
    switch (ctx.role) {
      case "macro":
        w = upward ? { ...NO_POSITIONS, w10: 1.0 + noise() } : { ...NO_POSITIONS, w2: 1.5 + noise() };
        break;
      case "bank":
        w = upward ? { ...NO_POSITIONS, w2: 0.4, w10: 0.6 } : { ...NO_POSITIONS, w2: 1.0 };
        break;
      case "pension":
        w = { ...NO_POSITIONS, w30: upward ? 1.2 : 0.9 };
        break;
      case "balanced":
        w = upward ? { ...NO_POSITIONS, equityFutures: 0.55, w10: 0.45 } : { ...NO_POSITIONS, equityFutures: 0.6, w2: 0.2, w10: 0.2 };
        break;
    }
  }

  return checkAllocation(ctx.role, w, ctx.capital, ctx.curve).ok ? w : bench;
}

/**
 * Hidden house funds for a session (spec: Session formats): below 41 players,
 * enough to reach 8 funds; from 41 players up, 3.
 */
export function houseFundCount(humanFunds: number, players: number, minEntries = 8, largeSession = 41, largeSessionCount = 3): number {
  return players >= largeSession ? largeSessionCount : Math.max(minEntries - humanFunds, 0);
}

/** Assign a role and strategy to each house fund, cycling through the roles in play. */
export function assignHouseFunds(count: number, roles: readonly Role[], rng: Rng): Array<{ role: Role; strategy: HouseStrategy }> {
  const strategies: HouseStrategy[] = ["benchmark", "trend", "carry"];
  const offset = Math.floor(rng.next() * strategies.length);
  return Array.from({ length: count }, (_, i) => ({
    role: roles[i % roles.length]!,
    strategy: strategies[(i + offset) % strategies.length]!,
  }));
}
