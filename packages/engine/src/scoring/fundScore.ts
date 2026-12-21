/**
 * Role risk budget scaled to the window: tau_r = tau sqrt(dt / 0.25), so a
 * 7-day and a 9-month window carry equal weight in the rankings.
 */
export function scaledTau(tauRole: number, dtYears: number): number {
  if (!(dtYears > 0)) throw new RangeError("dt must be positive");
  return tauRole * Math.sqrt(dtYears / 0.25);
}

/** Normalized excess return: (R - B) / tau_r. */
export function normalizedExcess(fundReturn: number, benchmarkReturn: number, tauRole: number, dtYears: number): number {
  return (fundReturn - benchmarkReturn) / scaledTau(tauRole, dtYears);
}

/** Forecast points for one round: (total / rounds) x percentile of the interval score. */
export function forecastRoundPoints(percentile: number, rounds: number, total = 200): number {
  return (total / rounds) * percentile;
}

/** Risk-adjusted points (component B): total x percentile of IR*. */
export function riskAdjustedPoints(percentile: number, total = 300): number {
  return total * percentile;
}

export interface PenaltyCounts {
  blowUps: number;
  marginShortfallPoints: number;
  marginShortfalls: number;
  drawdownStops: number;
}

export function penaltyPoints(p: PenaltyCounts, drawdownStopPoints = 20, blowUpPoints = 100): number {
  return p.blowUps * blowUpPoints + p.marginShortfallPoints + p.drawdownStops * drawdownStopPoints;
}

export interface AwardStanding {
  total: number;
  riskAdjusted: number;
  forecast: number;
  maxDrawdown: number;
  penalties: PenaltyCounts;
  /** Seeded draw in [0, 1), logged in the event log. */
  draw: number;
}

/**
 * Award ordering (spec: Engine spec, Tie-breaking): higher total, then fewer
 * blow-ups, margin shortfalls, and drawdown stops, then higher B, higher
 * forecast points, smaller max drawdown, and finally the seeded draw.
 * Returns a negative number when `a` ranks ahead of `b`.
 */
export function compareForAwards(a: AwardStanding, b: AwardStanding): number {
  const keys: Array<[number, number]> = [
    [b.total, a.total],
    [a.penalties.blowUps, b.penalties.blowUps],
    [a.penalties.marginShortfalls, b.penalties.marginShortfalls],
    [a.penalties.drawdownStops, b.penalties.drawdownStops],
    [b.riskAdjusted, a.riskAdjusted],
    [b.forecast, a.forecast],
    [a.maxDrawdown, b.maxDrawdown],
    [a.draw, b.draw],
  ];
  for (const [x, y] of keys) if (x !== y) return x - y;
  return 0;
}
