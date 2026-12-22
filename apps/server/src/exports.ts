import type { Room } from "./room.ts";
import type { Standing } from "./views.ts";

const cell = (x: unknown): string => {
  const t = x === null || x === undefined ? "" : String(x);
  // Quote fields with separators, and defuse spreadsheet formulas in names players typed.
  const safe = /^[=+\-@\t\r]/.test(t) && Number.isNaN(Number(t)) ? `'${t}` : t;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const csv = (rows: unknown[][]): string => rows.map((r) => r.map(cell).join(",")).join("\n") + "\n";

/** Final or current standings with every score part (spec: Facilitator console, exports). */
export function resultsCsv(room: Room, standings: Standing[] | null): string {
  const s = room.state;
  const rows: unknown[][] = [["rank", "fund", "role", "tier", "members", "total", "round_points", "risk_adjusted_points", "forecast_points", "penalty_points", "drawdown_stops", "margin_shortfalls", "blow_ups", "inactive", "eligible"]];
  for (const x of standings ?? []) {
    const members = (s.funds[x.fundId]?.deskOrder ?? []).map((id) => s.players[id]?.name ?? id).join("; ");
    rows.push([x.rank, x.name, x.role, x.tier, members, x.total.toFixed(1), x.roundPoints.toFixed(1), x.riskAdjustedPoints.toFixed(1), x.forecastPoints.toFixed(1), x.penaltyPoints, x.penalties.drawdownStops, x.penalties.marginShortfalls, x.penalties.blowUps, x.inactive, x.eligible]);
  }
  return csv(rows);
}

/** Who bought each auction: every bidder's award, market agents included, with each round's clearing. */
export function auctionsCsv(room: Room): string {
  const s = room.state;
  const rows: unknown[][] = [["round", "stop_out_pct", "when_issued_pct", "tail_bp", "bid_to_cover", "allotted_at_high", "bidder", "kind", "award_usd"]];
  for (const a of s.monitor.auctions) {
    for (const [bidder, award] of Object.entries(a.awards).sort((x, y) => y[1] - x[1])) {
      const fundId = bidder.startsWith("fund:") ? bidder.slice(5) : null;
      const meta = fundId ? s.funds[fundId] : null;
      const kind = !fundId ? "market agent" : meta?.house ? "house fund" : "player fund";
      rows.push([a.round, (a.stopOut * 100).toFixed(3), (a.whenIssued * 100).toFixed(3), a.tailBp.toFixed(2), a.bidToCover.toFixed(2), a.allottedAtHigh.toFixed(4), meta?.name ?? bidder, kind, Math.round(award)]);
    }
  }
  return csv(rows);
}
