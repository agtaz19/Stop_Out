import { BP } from "../core/units.ts";
import { type EpisodeFile, type MarketWindow, windowStart } from "../market/window.ts";
import type { AgentMarketState } from "./auctionAgents.ts";

/** Pre-window statistics from a built episode's analyst panel that the auction agents read. */
export interface AgentPanel {
  /** The 10y against its trailing 1-year average at the window start, in bp. */
  tenYearVsAverageBp: number | null;
  /** The broad dollar's change before the window, in percent (null until phase 8 builds it). */
  dollarChangePct: number | null;
}

/** The agent-facing part of an episode's analyst panel. Fictional and uploaded rounds have none. */
export function episodeAgentPanel(ep: EpisodeFile): AgentPanel {
  const vsAvg = ep.derived?.analyst_panel?.dgs10?.vs_1y_avg_bp;
  return { tenYearVsAverageBp: typeof vsAvg === "number" ? vsAvg : null, dollarChangePct: null };
}

/**
 * The market state the auction agents bid on (spec: Engine spec, Market
 * agents): last round's 10y move, the curve's slope and the VIX where the
 * window opens, the analyst panel's level against its 1-year average, and
 * the round's bias tags. Slope and VIX are unaffected by blinding.
 */
export function auctionMarketState(
  window: MarketWindow,
  inputs: { lastTenYearChangeBp: number; tags?: readonly string[]; panel?: AgentPanel | null },
): AgentMarketState {
  const start = windowStart(window);
  return {
    tenYearChangeBp: inputs.lastTenYearChangeBp,
    tenYearVsAverageBp: inputs.panel?.tenYearVsAverageBp ?? 0,
    slope2s10sBp: (start.curve["10y"] - start.curve["2y"]) / BP,
    vix: start.vix,
    dollarChangePct: inputs.panel?.dollarChangePct ?? 0,
    tags: [...(inputs.tags ?? [])],
  };
}
