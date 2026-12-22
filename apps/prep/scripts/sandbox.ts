/**
 * The desk prep sandbox on the command line: the same engine and the same
 * practice windows as the offline page.
 *
 *   pnpm --filter @stop-out/prep sandbox -- --role macro --tier mid --window selloff --w10 2 --w2 0.3 --lower 6.4 --upper 7.0
 *   pnpm --filter @stop-out/prep sandbox -- --role bank --window inflation-scare --tag htm
 *   pnpm --filter @stop-out/prep sandbox -- --role macro --window rally --bid 5.96:20 --bid 5.98:10
 *   pnpm --filter @stop-out/prep sandbox -- --list
 *
 * Weights are shares of capital (2 means 200%). Yields are in percent.
 * Without weights, the fund holds its benchmark.
 */
import { parseArgs } from "node:util";
import { MANDATES, type Regime, REGIMES, type Role, type Tier } from "@stop-out/engine";
import { bp, num, pct, signedPct, signedUsd, usd, yieldPct } from "../src/format.ts";
import { runSandbox, type SandboxInput, startingWeights, TIER_DEFAULT } from "../src/sandbox.ts";
import { printTable } from "../src/text.ts";
import { practiceWindow, windowFacts } from "../src/windows.ts";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    role: { type: "string", default: "macro" },
    tier: { type: "string", default: "mid" },
    window: { type: "string", default: "calm" },
    capital: { type: "string" },
    w2: { type: "string" },
    w10: { type: "string" },
    w30: { type: "string" },
    es: { type: "string" },
    steep: { type: "string" },
    tag: { type: "string" },
    lower: { type: "string" },
    upper: { type: "string" },
    bid: { type: "string", multiple: true },
    noncomp: { type: "string" },
    rounds: { type: "string" },
    list: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const fail = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};

if (values.help) {
  console.log(`Options:
  --role macro|bank|pension|balanced     --tier small|mid|large     --capital <$M>
  --window ${REGIMES.join("|")}
  --w2 --w10 --w30 --es --steep <weight>  shares of capital; unset ones are 0, all unset is the benchmark
  --tag afs|htm                           banks: how new bonds are booked
  --lower --upper <yield %>               the fund's 80% range for the 10y at the end
  --bid <yield %>:<size $M>               a competitive auction bid (up to 3)
  --noncomp <size $M>                     a non-competitive auction bid
  --rounds <n>                            session length for points (default 8)
  --list                                  the practice windows`);
  process.exit(0);
}

if (values.list) {
  for (const r of REGIMES) {
    const p = practiceWindow(r);
    const f = windowFacts(p.window);
    console.log(`${r.padEnd(16)} ${p.label.padEnd(30)} ${f.days} trading days, 10y ${yieldPct(f.start["10y"], 2)}, VIX ${num(f.vixStart, 0)}. ${p.note}`);
  }
  process.exit(0);
}

const role = values.role as Role;
const tier = values.tier as Tier;
const regime = values.window as Regime;
if (!(role in MANDATES)) fail(`unknown role ${role}`);
if (!(tier in TIER_DEFAULT)) fail(`unknown tier ${tier}`);
if (!REGIMES.includes(regime)) fail(`unknown window ${regime}; one of ${REGIMES.join(", ")}`);

const n = (s: string | undefined, label: string): number | undefined => {
  if (s === undefined) return undefined;
  const x = Number(s);
  if (!Number.isFinite(x)) fail(`${label} must be a number`);
  return x;
};
const given = [values.w2, values.w10, values.w30, values.es, values.steep].some((x) => x !== undefined);
const weights = given
  ? { w2: n(values.w2, "w2") ?? 0, w10: n(values.w10, "w10") ?? 0, w30: n(values.w30, "w30") ?? 0, equityFutures: n(values.es, "es") ?? 0, steepener: n(values.steep, "steep") ?? 0 }
  : startingWeights(role);

const input: SandboxInput = { role, tier, regime, weights };
const capital = n(values.capital, "capital");
if (capital !== undefined) input.capital = capital * 1e6;
if (values.tag === "afs" || values.tag === "htm") input.bankTag = values.tag;
const lower = n(values.lower, "lower");
const upper = n(values.upper, "upper");
if ((lower === undefined) !== (upper === undefined)) fail("give both --lower and --upper");
if (lower !== undefined && upper !== undefined) {
  if (!(lower < upper)) fail("--lower must be below --upper");
  input.forecast = { lower: lower / 100, upper: upper / 100 };
}
if (values.bid?.length) {
  input.auction = {
    mode: "competitive",
    bids: values.bid.map((b) => {
      const [y, s] = b.split(":");
      return { yield: (n(y, "bid yield") ?? NaN) / 100, size: (n(s, "bid size") ?? NaN) * 1e6 };
    }),
  };
} else if (values.noncomp !== undefined) input.auction = { mode: "noncompetitive", size: (n(values.noncomp, "noncomp") ?? 0) * 1e6 };
const rounds = n(values.rounds, "rounds");
if (rounds !== undefined) input.rounds = rounds;

const r = runSandbox(input);
const p = practiceWindow(regime);
const f = windowFacts(p.window);

console.log(`\n${p.label}: ${p.note}`);
console.log(`${f.days} trading days (${num(f.dtYears * 12, 1)} months). VIX ${num(f.vixStart, 0)} at the open.\n`);
printTable(["Curve at the open", "3m", "2y", "5y", "10y", "30y"], [["Yield", ...(["3m", "2y", "5y", "10y", "30y"] as const).map((k) => yieldPct(f.start[k], 2))]]);

console.log(`\n${role} fund, ${tier}, ${usd(r.capital)}. Holding: ${(Object.entries(r.held) as [string, number][]).filter(([, w]) => w !== 0).map(([k, w]) => `${k} ${pct(w, 0)}`).join(", ") || "all cash"}`);

if (r.auction) {
  const a = r.auction;
  console.log(`\nAuction: ${usd(a.offering, 0)} of new 10y notes, when-issued ${yieldPct(a.whenIssued)}.`);
  if (!a.ok) console.log(`  Bid refused: ${a.violations.join("; ")}`);
  console.log(`  Stop-out ${yieldPct(a.stopOut)}, tail ${bp(a.tailBp, 1)}, bid-to-cover ${num(a.bidToCover)}x. Awarded ${usd(a.award)}${a.award > 0 ? `, entry gain ${signedUsd(a.entryGainUsd, 2)}` : ""}.`);
}

console.log(`\nLimits: DV01 $${num(r.check.dv01Per100M / 1000, 0)}k per $100M, gross ${num(r.check.gross)}x, initial margin ${usd(r.check.initialMargin)}.`);
console.log(`Margin bar: ${usd(r.check.marginBuffer)} spare, absorbs ${r.check.bufferBp === Infinity ? "any rise in yields" : `a ${num(r.check.bufferBp, 0)}bp rise`}.`);
if (!r.round) {
  console.log(`\nThe phone would not accept this book:\n  ${r.check.violations.join("\n  ")}`);
  process.exit(1);
}

const x = r.round;
console.log("");
printTable(
  ["P&L by instrument", "Dollars", "Return"],
  [
    ...(
      [
        ["2y notes", "w2"],
        ["10y notes", "w10"],
        ["30y bonds", "w30"],
        ["S&P futures", "equityFutures"],
        ["2s10s steepener", "steepener"],
        ["Cash", "cash"],
        ["Repo financing", "repo"],
        ["Trading cost", "tradingCost"],
      ] as const
    )
      .filter(([, k]) => x.pnlUsd[k] !== 0)
      .map(([label, k]) => [label, signedUsd(x.pnlUsd[k], 2), signedPct(x.pnlUsd[k] / r.capital)]),
    ["Total", signedUsd(x.totalPnlUsd, 2), signedPct(x.fundReturn)],
  ],
);

console.log(`\nBenchmark ${signedPct(x.benchmarkReturn)}. Excess ${signedPct(x.activeReturn)}, normalized ${num(x.normalizedExcess)}.`);
const m = x.margin;
console.log(
  m.variationMargin > 0
    ? `Margin call at the worst point (${m.worstDate}): ${usd(m.variationMargin)} against ${usd(m.buffer)}. ${m.met ? "Met." : `Short ${usd(m.shortfall)}: positions sold at the worst prices, −${m.penaltyPoints} points.`}`
    : "No margin call.",
);
if (x.forcedSaleCostUsd > 0) console.log(`Forced-sale cost ${usd(x.forcedSaleCostUsd, 2)}.`);
console.log(`Drawdown stop at ${pct(x.drawdownLimit, 0)} below the active peak: ${x.drawdownStop ? "hit. Half capital next round, −20 points." : `not hit (${pct(Math.max(0, -x.activeReturn), 1)} below).`}`);
if (x.blowUp) console.log(`Blow-up: the fund is liquidated and relaunched at a quarter of its size, −100 points.`);
if (x.bank) {
  console.log(`Bank: unrealized HTM ${usd(x.bank.unrealized)}, run chance ${pct(x.bank.runProbability, 1)}${x.bank.run ? `, a run happened (HTM loss made real ${usd(x.bank.realizedHtm)})` : ""}.`);
  if (x.bank.unrealized !== 0) console.log(`HTM bonds are marked to market at the end of the game; marked now, this round's excess would be ${signedPct(x.bank.excessIfMarked)}.`);
}
console.log(`\nRank ${x.rank} of ${r.field} (percentile ${pct(x.percentile, 0)}): ${num(x.roundPoints, 1)} of ${num(x.perRound, 1)} round points.`);
if (r.forecast) {
  const fc = r.forecast;
  console.log(`Forecast: the 10y ended at ${yieldPct(fc.outcome)}. Interval score ${num(fc.intervalScoreBp, 0)} (percentile ${pct(fc.percentile, 0)}): ${num(fc.points, 1)} forecast points.`);
}
console.log(`Penalty points this round: ${x.penaltyPoints}.`);
