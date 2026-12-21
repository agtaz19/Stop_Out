import { percentileRanks } from "./percentileRanks.ts";
import { shrunkInformationRatio } from "./shrunkInformationRatio.ts";
import { type AwardStanding, compareForAwards, type PenaltyCounts } from "./fundScore.ts";

/** One entrant's result in one round: a fund (Desk Score) or a team member (Top PM). */
export interface RoundEntry {
  id: string;
  /** Hidden house funds count in every rank but never appear on the board. */
  visible: boolean;
  normalizedExcess: number;
  /** Interval score of the forecast in bp, or null if none was submitted. */
  forecastIntervalScore: number | null;
  penalties: PenaltyCounts;
}

export interface EntrantScore {
  id: string;
  visible: boolean;
  /** Round performance, out of 500. */
  roundPoints: number;
  /** Risk-adjusted game return, out of 300. */
  riskAdjustedPoints: number;
  irStar: number;
  /** Forecast calibration, out of 200. */
  forecastPoints: number;
  penaltyPoints: number;
  penalties: PenaltyCounts;
  total: number;
}

export interface ScoringWeights {
  rounds: number;
  risk: number;
  forecast: number;
  drawdownStop: number;
  blowUp: number;
  irFloor: number;
}

export const DEFAULT_WEIGHTS: ScoringWeights = { rounds: 500, risk: 300, forecast: 200, drawdownStop: 20, blowUp: 100, irFloor: 0.25 };

const ZERO_PENALTIES: PenaltyCounts = { blowUps: 0, marginShortfalls: 0, marginShortfallPoints: 0, drawdownStops: 0 };

/**
 * Score a session (spec: Scoring). Per round, entrants are ranked on
 * normalized excess return and, among those who submitted one, on forecast
 * interval score; each round is worth 500 / rounds and 200 / rounds at the
 * top. Risk-adjusted points rank the shrunk information ratio over all
 * rounds. Penalties come off the total. Works for six- and eight-round
 * sessions and for funds or team members alike.
 */
export function scoreSession(rounds: ReadonlyArray<ReadonlyArray<RoundEntry>>, weights: ScoringWeights = DEFAULT_WEIGHTS): EntrantScore[] {
  const n = rounds.length;
  if (n === 0) return [];
  const ids = rounds[0]!.map((e) => e.id);
  const acc = new Map<string, { visible: boolean; A: number; F: number; excess: number[]; penalties: PenaltyCounts }>();
  for (const e of rounds[0]!) acc.set(e.id, { visible: e.visible, A: 0, F: 0, excess: [], penalties: { ...ZERO_PENALTIES } });

  for (const round of rounds) {
    if (round.length !== ids.length || round.some((e) => !acc.has(e.id))) throw new Error("every entrant must appear in every round");
    const p = percentileRanks(round.map((e) => e.normalizedExcess));
    round.forEach((e, i) => {
      const a = acc.get(e.id)!;
      a.A += (weights.rounds / n) * p[i]!;
      a.excess.push(e.normalizedExcess);
      a.penalties = {
        blowUps: a.penalties.blowUps + e.penalties.blowUps,
        marginShortfalls: a.penalties.marginShortfalls + e.penalties.marginShortfalls,
        marginShortfallPoints: a.penalties.marginShortfallPoints + e.penalties.marginShortfallPoints,
        drawdownStops: a.penalties.drawdownStops + e.penalties.drawdownStops,
      };
    });
    const forecasters = round.filter((e) => e.forecastIntervalScore !== null);
    const fp = percentileRanks(forecasters.map((e) => e.forecastIntervalScore!), false);
    forecasters.forEach((e, i) => {
      acc.get(e.id)!.F += (weights.forecast / n) * fp[i]!;
    });
  }

  const irs = ids.map((id) => shrunkInformationRatio(acc.get(id)!.excess, weights.irFloor));
  const pB = percentileRanks(irs);
  return ids.map((id, i) => {
    const a = acc.get(id)!;
    const B = weights.risk * pB[i]!;
    const penaltyPoints =
      a.penalties.blowUps * weights.blowUp + a.penalties.marginShortfallPoints + a.penalties.drawdownStops * weights.drawdownStop;
    return {
      id,
      visible: a.visible,
      roundPoints: a.A,
      riskAdjustedPoints: B,
      irStar: irs[i]!,
      forecastPoints: a.F,
      penaltyPoints,
      penalties: a.penalties,
      total: a.A + B + a.F - penaltyPoints,
    };
  });
}

/**
 * The leaderboard: visible entrants only, ordered by total and the award
 * tie-breaks (spec: Engine spec, Tie-breaking). Hidden entrants already
 * shaped every rank above and are simply left out of the list.
 */
export function leaderboard(
  scores: readonly EntrantScore[],
  extras: Readonly<Record<string, { maxDrawdown: number; draw: number }>>,
): EntrantScore[] {
  const standing = (s: EntrantScore): AwardStanding => ({
    total: s.total,
    riskAdjusted: s.riskAdjustedPoints,
    forecast: s.forecastPoints,
    penalties: s.penalties,
    maxDrawdown: extras[s.id]?.maxDrawdown ?? 0,
    draw: extras[s.id]?.draw ?? 0,
  });
  return scores.filter((s) => s.visible).sort((a, b) => compareForAwards(standing(a), standing(b)));
}
