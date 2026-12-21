import type { EpisodeFile } from "../market/window.ts";
import type { SessionPlan } from "../scenario/plan.ts";
import type { Strategy } from "./bots.ts";
import { type SessionMetrics, simulateSession } from "./runSession.ts";
import { stat, type Stat } from "./calibrate.ts";

/**
 * Preflight (spec: Session plans, Plan check): rehearse a facilitator's plan
 * with bots before the event and report what it is likely to do to players.
 * The plan check finds rules broken; preflight finds rounds that are legal
 * but harsh, auctions likely to fail, and penalties that will dominate.
 */
export interface PreflightOptions {
  players: number;
  /** Rehearsals to run; more gives steadier numbers (default 12). */
  sessions?: number;
  format?: "in_person" | "remote" | "hybrid";
  strategyMix?: Readonly<Record<Strategy, number>>;
  loadEpisode?: (id: string) => EpisodeFile;
  seed?: string;
}

export interface PreflightRound {
  round: number;
  tenYearMoveBp: number;
  drawdownStopShare: Stat;
  marginShortfallShare: Stat;
  blowUpShare: Stat;
  auction: { bidToCover: Stat; tailBp: Stat; playerShare: Stat } | null;
}

export interface PreflightReport {
  sessions: number;
  rounds: PreflightRound[];
  falseFlagsPerSession: number;
  warnings: string[];
}

/** Warning thresholds: a round where more than these shares are penalized, or an auction outside these bounds. */
export const PREFLIGHT_LIMITS = {
  drawdownStopShare: 0.25,
  marginShortfallShare: 0.3,
  blowUpShare: 0.05,
  tailBpHigh: 2.5,
  tailBpLow: -2,
  bidToCoverLow: 2,
  falseFlagsPerSession: 0.5,
};

export function preflight(plan: SessionPlan, opts: PreflightOptions): PreflightReport {
  const n = opts.sessions ?? 12;
  const runs: SessionMetrics[] = [];
  for (let i = 0; i < n; i += 1) {
    runs.push(
      simulateSession({
        players: opts.players,
        seed: `${opts.seed ?? "preflight"}-${i}`,
        plan,
        ...(opts.format ? { format: opts.format } : {}),
        ...(opts.strategyMix ? { strategyMix: opts.strategyMix } : {}),
        ...(opts.loadEpisode ? { loadEpisode: opts.loadEpisode } : {}),
      }),
    );
  }

  const rounds: PreflightRound[] = plan.rounds.map((_, i) => {
    const per = runs.map((r) => r.perRound[i]!);
    const auctions = runs.flatMap((r) => r.auctions.filter((a) => a.round === i + 1));
    return {
      round: i + 1,
      tenYearMoveBp: per[0]?.tenYearMoveBp ?? 0,
      drawdownStopShare: stat(per.map((p) => p.drawdownStopShare)),
      marginShortfallShare: stat(per.map((p) => p.marginShortfallShare)),
      blowUpShare: stat(per.map((p) => p.blowUpShare)),
      auction:
        auctions.length > 0
          ? { bidToCover: stat(auctions.map((a) => a.bidToCover)), tailBp: stat(auctions.map((a) => a.tailBp)), playerShare: stat(auctions.map((a) => a.playerShare)) }
          : null,
    };
  });

  const L = PREFLIGHT_LIMITS;
  const pct = (x: number) => `${Math.round(100 * x)}%`;
  const warnings: string[] = [];
  for (const r of rounds) {
    const at = `Round ${r.round} (10y ${r.tenYearMoveBp >= 0 ? "+" : ""}${Math.round(r.tenYearMoveBp)}bp)`;
    if (r.drawdownStopShare.mean > L.drawdownStopShare) warnings.push(`${at}: about ${pct(r.drawdownStopShare.mean)} of players hit the drawdown stop.`);
    if (r.marginShortfallShare.mean > L.marginShortfallShare) warnings.push(`${at}: about ${pct(r.marginShortfallShare.mean)} of funds fall short on margin.`);
    if (r.blowUpShare.mean > L.blowUpShare) warnings.push(`${at}: about ${pct(r.blowUpShare.mean)} of funds blow up.`);
    if (r.auction) {
      if (r.auction.tailBp.mean > L.tailBpHigh) warnings.push(`${at}: the auction tails by about ${r.auction.tailBp.mean.toFixed(1)}bp; raise agent demand or shrink the offering if that is not the point.`);
      if (r.auction.tailBp.mean < L.tailBpLow) warnings.push(`${at}: the auction stops through by about ${(-r.auction.tailBp.mean).toFixed(1)}bp; it will look easy.`);
      if (r.auction.bidToCover.mean < L.bidToCoverLow) warnings.push(`${at}: bid-to-cover is about ${r.auction.bidToCover.mean.toFixed(2)}, below 2.`);
    }
  }
  const falseFlagsPerSession = runs.reduce((s, r) => s + r.falseFlags.length, 0) / n;
  if (falseFlagsPerSession > L.falseFlagsPerSession) {
    warnings.push(`Surveillance raises about ${falseFlagsPerSession.toFixed(1)} false flags per session with these thresholds; restore the preset values or lower the false-flag budget.`);
  }
  return { sessions: n, rounds, falseFlagsPerSession, warnings };
}
