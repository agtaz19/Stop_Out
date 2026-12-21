import type { Rng } from "../core/rng.ts";
import { BP } from "../core/units.ts";
import type { BidderClass, CompetitiveBid } from "../auctions/clear.ts";

/** Market state the agents react to (spec: Market agents). All inputs are shift-invariant. */
export interface AgentMarketState {
  /** Last round's change in the 10y, in bp. */
  tenYearChangeBp: number;
  /** The 10y against its trailing 1-year average, in bp. */
  tenYearVsAverageBp: number;
  /** 10y minus 2y, in bp. */
  slope2s10sBp: number;
  vix: number;
  /** Change in the broad dollar over the last round, in percent. */
  dollarChangePct: number;
  /** Episode tags that schedule biases (tariff, flight-to-quality, quarter-end, ...). */
  tags: readonly string[];
}

export type AgentType = "foreignOfficial" | "foreignPrivate" | "realMoney" | "hedgeFund" | "houseDealer";

interface Archetype {
  bidderClass: BidderClass;
  count: number;
  /** Mean total demand of all agents of this type, as a multiple of the offering. */
  demandMultiple: number;
  /** Log-normal size noise. */
  sizeSigma: number;
  /** Mean bid spread over WI and its noise, in bp. */
  spreadBp: number;
  spreadNoiseBp: number;
}

/**
 * Default archetypes. Non-dealer agents bring about 0.6x the offering on
 * average and the three house dealers 1.05x (35% each, the award cap), so
 * agents alone cover about 1.65x, in line with the spec's 1.6x target.
 * These are starting values for the phase 3 calibration.
 */
export const ARCHETYPES: Readonly<Record<AgentType, Archetype>> = {
  // Non-dealer demand calibrated in phase 3 (docs/CALIBRATION.md): about 0.9x
  // the offering in total, so tails average under 1bp.
  foreignOfficial: { bidderClass: "indirect", count: 4, demandMultiple: 0.3, sizeSigma: 0.2, spreadBp: 0, spreadNoiseBp: 0.3 },
  foreignPrivate: { bidderClass: "indirect", count: 6, demandMultiple: 0.22, sizeSigma: 0.25, spreadBp: 0.2, spreadNoiseBp: 0.5 },
  realMoney: { bidderClass: "direct", count: 7, demandMultiple: 0.22, sizeSigma: 0.25, spreadBp: 0.3, spreadNoiseBp: 0.6 },
  hedgeFund: { bidderClass: "direct", count: 7, demandMultiple: 0.15, sizeSigma: 0.35, spreadBp: 0.5, spreadNoiseBp: 0.8 },
  houseDealer: { bidderClass: "dealer", count: 3, demandMultiple: 1.05, sizeSigma: 0, spreadBp: 2, spreadNoiseBp: 0 },
};

/** Log-size and spread adjustments from the market state and scheduled biases. */
function biases(type: AgentType, s: AgentMarketState): { logSize: number; spreadBp: number } {
  const has = (t: string) => s.tags.includes(t);
  switch (type) {
    case "foreignOfficial":
      return { logSize: (has("tariff") ? Math.log(0.6) : 0) + (has("flight-to-quality") ? Math.log(1.2) : 0), spreadBp: 0 };
    case "foreignPrivate":
      return {
        // Bigger and more aggressive when the 10y sits above its 1-year average; pulls back when the dollar falls hard.
        logSize: 0.004 * s.tenYearVsAverageBp + (s.dollarChangePct < -3 ? Math.log(0.7) : 0),
        spreadBp: -0.005 * s.tenYearVsAverageBp,
      };
    case "realMoney":
      return { logSize: (s.tenYearChangeBp >= 40 ? Math.log(1.3) : 0) + (has("quarter-end") ? Math.log(1.2) : 0), spreadBp: 0 };
    case "hedgeFund":
      return {
        // Trend followers: more demand after yields fell; shrink and widen when the VIX is above 35.
        logSize: -0.005 * s.tenYearChangeBp + (s.vix > 35 ? Math.log(0.4) : 0),
        spreadBp: s.vix > 35 ? 1.5 : 0,
      };
    case "houseDealer":
      return { logSize: 0, spreadBp: Math.max(0, (s.vix - 20) / 20) };
  }
}

/**
 * Seeded agent bids for one auction (spec: Market agents):
 *
 *   Q_j = Qbar_k exp(beta_k z + b_k + sigma_k eps_j),   y_j = y_WI + mu_k + gamma_k z + nu_k u_j
 *
 * House dealers bid WI +1 to +3bp (widening with the VIX) for 35% of the
 * offering each, so together they can absorb whatever is left. Bids are
 * never shown to players; only the aggregate class shares are.
 */
export function generateAgentBids(
  offering: number,
  whenIssued: number,
  state: AgentMarketState,
  rng: Rng,
  archetypes: Readonly<Record<AgentType, Archetype>> = ARCHETYPES,
  tone: { sizeSigma: number; spreadBp: number } = { sizeSigma: 0, spreadBp: 0 },
): CompetitiveBid[] {
  const bids: CompetitiveBid[] = [];
  // Auction tone: one shock shared by every non-dealer, so some auctions go
  // well and some badly, as real ones do. Positive z means strong demand.
  const z = tone.sizeSigma > 0 || tone.spreadBp > 0 ? rng.normal() : 0;
  for (const [type, a] of Object.entries(archetypes) as [AgentType, Archetype][]) {
    const b = biases(type, state);
    const meanEach = (a.demandMultiple * offering) / a.count;
    for (let j = 0; j < a.count; j += 1) {
      const dealer = type === "houseDealer";
      const toneLog = dealer ? 0 : tone.sizeSigma * z - (tone.sizeSigma * tone.sizeSigma) / 2;
      const size = dealer ? meanEach : meanEach * Math.exp(b.logSize + toneLog + a.sizeSigma * rng.normal() - (a.sizeSigma * a.sizeSigma) / 2);
      const spread = dealer ? rng.uniform(1, 3) + b.spreadBp : a.spreadBp + b.spreadBp - tone.spreadBp * z + a.spreadNoiseBp * rng.normal();
      // Bids are quoted to 0.1bp.
      const bidYield = whenIssued + (Math.round(spread * 10) / 10) * BP;
      bids.push({ bidder: `agent:${type}-${j + 1}`, bidderClass: a.bidderClass, yield: bidYield, size });
    }
  }
  return bids;
}
