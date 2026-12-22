/**
 * Calibration report (phase 3). Simulates batches of sessions with bots at
 * each session size, with colluders planted, and prints Markdown tables of
 * the results against the targets. Deterministic: the same code gives the
 * same numbers.
 *
 *   node scripts/calibrate.ts            # standard sizes
 *   node scripts/calibrate.ts --quick    # fewer sessions, for a check
 */
import { type BatchSummary, checkTargets, runBatch, type Targets, TARGETS } from "../src/index.ts";

// The engine compiles without Node's types; declare the little this script uses.
declare const process: { argv: string[]; stderr: { write(s: string): void } };
declare const console: { log(...args: unknown[]): void };

const quick = process.argv.includes("--quick");
const SIZES: Array<[players: number, sessions: number]> = quick
  ? [[12, 6], [60, 6], [300, 2]]
  : [[12, 80], [30, 30], [60, 30], [100, 20], [300, 8], [1000, 12]];
const PLANT = { mirrorPairs: 1, copyPairs: 1, auctionRings: 1 };

const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "n/a");
const pct = (x: number) => `${Math.round(100 * x)}%`;
const caught = (s: BatchSummary, k: string) => {
  const d = s.detection[k];
  return d ? `${d.caught}/${d.planted}` : "n/a";
};

// Honest sessions (no colluders) for auctions and balance; planted sessions for surveillance.
const honest: BatchSummary[] = [];
const results: BatchSummary[] = [];
for (const [players, sessions] of SIZES) {
  const t0 = Date.now();
  honest.push(runBatch({ players }, sessions, "cal", () => Date.now()));
  results.push(runBatch({ players, plant: PLANT }, sessions, "plant", () => Date.now()));
  process.stderr.write(`${players} players: ${2 * sessions} sessions in ${((Date.now() - t0) / 1000).toFixed(1)}s\n`);
}

const out: string[] = [];
out.push("### Auctions\n");
out.push("| Players | Auctions | Bid-to-cover | Tail, mean ± sd (bp) | Tail p10 to p90 (bp) | Player share | Agents alone |");
out.push("|---|---|---|---|---|---|---|");
for (const s of honest) {
  const a = s.auction;
  out.push(`| ${s.players} | ${s.sessions * (s.players < 13 ? 2 : 3)} | ${f(a.bidToCover.mean)} | ${f(a.tailBp.mean)} ± ${f(a.tailBp.sd)} | ${f(a.tailBp.p10, 1)} to ${f(a.tailBp.p90, 1)} | ${pct(a.playerShare.mean)} | ${f(a.agentOnlyCover.mean)}x |`);
}
out.push("\n### Surveillance\n");
out.push("False flags are counted in honest sessions. Detection is counted in separate sessions with one mirror pair, one copy pair, and one auction ring of three large funds planted.\n");
out.push("| Players | Sessions | False flags per session | Mirror pairs caught | Copy pairs caught | Auction rings caught | Seconds per session |");
out.push("|---|---|---|---|---|---|---|");
for (const [i, s] of results.entries()) {
  out.push(`| ${s.players} | ${s.sessions} | ${f(honest[i]!.falseFlagsPerSession)} | ${caught(s, "mirrorPair")} | ${caught(s, "copyTiming")} | ${caught(s, "auctionCluster")} | ${f(s.secondsPerSession, 1)} |`);
}
out.push("\n### Balance by strategy (all sizes pooled)\n");
const pooled: Record<string, { n: number; pct: number; dd: number; mc: number }> = {};
for (const s of honest) {
  for (const [k, g] of Object.entries(s.byStrategy)) {
    const p = (pooled[k] ??= { n: 0, pct: 0, dd: 0, mc: 0 });
    p.n += g.funds;
    p.pct += g.meanPercentile * g.funds;
    p.dd += g.drawdownStopRate * g.funds;
    p.mc += g.marginShortfallRate * g.funds;
  }
}
out.push("| Strategy | Funds | Mean final percentile | Drawdown stops (share of member-rounds) | Margin shortfalls (share of fund-rounds) |");
out.push("|---|---|---|---|---|");
for (const [k, p] of Object.entries(pooled).sort((a, b) => b[1].pct / b[1].n - a[1].pct / a[1].n)) {
  out.push(`| ${k} | ${p.n} | ${f(p.pct / p.n)} | ${pct(p.dd / p.n)} | ${pct(p.mc / p.n)} |`);
}
out.push("\n### Targets\n");
out.push("| Players | Target | Value | Required | Met |");
out.push("|---|---|---|---|---|");
const merged = honest.map((h, i) => ({ ...h, detection: results[i]!.detection }));
const targets: Targets = TARGETS;
for (const s of merged) for (const c of checkTargets(s, targets)) out.push(`| ${s.players} | ${c.name} | ${f(c.value)} | ${c.target} | ${c.ok ? "yes" : "no"} |`);
console.log(out.join("\n"));
