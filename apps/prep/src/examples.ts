import {
  activeDrawdownLimit,
  awardedSleeve,
  bondRoundReturn,
  checkAllocation,
  clearAuction,
  convexity,
  type Curve,
  drawdown,
  forecastRoundPoints,
  type FundState,
  hitsDrawdownStop,
  intervalScore,
  MANDATES,
  type MarketDay,
  type MarketWindow,
  marginShortfallPenalty,
  modifiedDuration,
  NO_POSITIONS,
  normalizedExcess,
  pensionLiabilityReturn,
  percentileRanks,
  resolveBankRound,
  resolveFundRound,
  type Role,
  scaledTau,
  shrunkInformationRatio,
  type SleeveState,
  type SleeveWeights,
  tradingCostUsd,
  createRng,
  bankRunProbability,
} from "@stop-out/engine";
import { bp, num, pct, signedPct, signedUsd, usd, yieldPct } from "./format.ts";

/**
 * The seven worked examples of the desk prep kit (spec: Desk prep kit).
 * Every number is computed here by the engine functions the game server
 * runs, on small fixed markets, so an example can never disagree with the
 * game. Each example is one page: the question, the setup, a table, the
 * steps, and what to take from it.
 */
export interface Table {
  caption?: string;
  head: string[];
  rows: string[][];
}

export interface Example {
  id: string;
  title: string;
  question: string;
  setup: string[];
  tables: Table[];
  steps: string[];
  takeaway: string;
}

const W = (x: Partial<SleeveWeights>): SleeveWeights => ({ ...NO_POSITIONS, ...x });
const flat = (y: number): Curve => ({ "3m": y, "2y": y, "5y": y, "10y": y, "30y": y });
const shift = (c: Curve, s: Partial<Record<keyof Curve, number>> | number): Curve => {
  const o = { ...c };
  for (const k of Object.keys(o) as (keyof Curve)[]) o[k] += (typeof s === "number" ? s : (s[k] ?? 0)) * 1e-4;
  return o;
};
const DAY = 86400000;
const date = (d: number) => new Date(Date.UTC(2101, 0, 3) + d * DAY).toISOString().slice(0, 10);

/** A window from (day, curve, VIX, equity) points; dt follows the dates. */
function market(id: string, points: Array<{ day: number; curve: Curve; vix?: number; equity?: number }>): MarketWindow {
  const days: MarketDay[] = points.map((p) => ({ date: date(p.day), curve: p.curve, equity: p.equity ?? 100, vix: p.vix ?? 18 }));
  return { id, dtYears: points[points.length - 1]!.day / 365, equityDividends: 0, days };
}

const sleeve = (memberId: string, capital: number, weights: SleeveWeights = NO_POSITIONS): SleeveState => ({
  memberId,
  capital,
  weights,
  index: 1,
  peak: 1,
  activeIndex: 1,
  activePeak: 1,
  halfCapital: false,
});
const fund = (role: Role, capital: number): FundState => ({ fundId: "F", role, tier: "mid", originalCapital: capital, index: 1, peak: 1 });

/** The stress market used by the margin examples: yields up 70 to 90bp at the worst point, VIX 42, stocks down 16%. */
const C0 = flat(0.04);
const STRESS = market("stress", [
  { day: 0, curve: C0, vix: 18, equity: 100 },
  { day: 45, curve: shift(C0, { "2y": 30, "5y": 50, "10y": 70, "30y": 90 }), vix: 42, equity: 84 },
  { day: 91, curve: shift(C0, { "2y": 15, "5y": 25, "10y": 35, "30y": 40 }), vix: 28, equity: 93 },
]);

function bondExample(): Example {
  const dt = 0.25;
  const y = 0.04;
  const face = 10e6;
  const D = modifiedDuration(y, 10 - dt, y);
  const C = convexity(y, 10 - dt, y);
  const rows = [-50, -25, 0, 25, 50].map((m) => {
    const r = bondRoundReturn("10y", flat(y), shift(flat(y), m), dt);
    const dy = m * 1e-4;
    return [bp(m), signedPct(y * dt), signedPct(-D * dy), signedPct(0.5 * C * dy * dy), signedPct(r), signedUsd(r * face, 2)];
  });
  const calm = tradingCostUsd({ notional: face, halfSpreadBp: 1.5, stress: 1 });
  const rough = tradingCostUsd({ notional: face, halfSpreadBp: 1.5, stress: 2 });
  return {
    id: "bond",
    title: "1. A bond through a round",
    question: "You buy $10M of a new 10-year note at 4.00% and hold it for a 3-month round. What do you earn if yields move?",
    setup: ["Every yield starts at 4.00% (a flat curve) and moves in parallel. The note pays a 4.00% coupon, so it starts at par.", `Modified duration D = ${num(D)} and convexity C = ${num(C, 1)}, for the 9.75 years left at the end of the round.`],
    tables: [{ caption: "Return over the round by yield move", head: ["10y move", "Carry", "Duration", "Convexity", "Engine return", "P&L on $10M"], rows }],
    steps: [
      "Carry is the coupon earned over the round: 4.00% × 0.25 = 1.00%. It accrues whatever yields do.",
      "Duration is the first-order price effect: −D × Δy. A 25bp rise costs about " + pct(D * 0.0025) + ".",
      "Convexity adds ½ × C × Δy², which is positive in both directions: prices rise more on a rally than they fall on a selloff of the same size.",
      "The engine reprices the bond exactly, so the sum of the three columns is close to, but not exactly, the engine return.",
      `Trading costs are paid on the notional you trade: buying $10M costs ${num((calm / face) * 1e4, 1)}bp of it (${usd(calm, 2)}) at a VIX of 20 and ${num((rough / face) * 1e4, 1)}bp (${usd(rough, 2)}) at a VIX of 40, since the spread scales with volatility.`,
    ],
    takeaway: `Carry over duration is the breakeven: a rise of about ${Math.round(((y * dt) / D) * 1e4)}bp in a quarter uses up the coupon. Size a duration bet by the move you expect against that breakeven, and count the trading cost both ways.`,
  };
}

function auctionExample(): Example {
  const whenIssued = 0.0425;
  const comp = [
    { bidder: "Dealer A", bidderClass: "dealer" as const, yield: 0.0424, size: 250e6 },
    { bidder: "Real money B", bidderClass: "indirect" as const, yield: 0.04245, size: 300e6 },
    { bidder: "Direct C", bidderClass: "direct" as const, yield: 0.0425, size: 200e6 },
    { bidder: "Your fund", bidderClass: "direct" as const, yield: 0.04255, size: 50e6 },
    { bidder: "Dealer D", bidderClass: "dealer" as const, yield: 0.04255, size: 250e6 },
    { bidder: "Dealer E", bidderClass: "dealer" as const, yield: 0.04265, size: 400e6 },
  ];
  const nonComp = [
    { bidder: "Small fund F", size: 10e6 },
    { bidder: "Small fund G", size: 5e6 },
  ];
  const r = clearAuction({ offering: 1e9, whenIssued, competitive: comp, nonCompetitive: nonComp, awardCap: 0.35, nonCompetitiveMax: 10e6 });
  const yours = r.awards["Your fund"] ?? 0;
  const secondary = whenIssued + 0.5 * r.tailBp * 1e-4;
  const gain = awardedSleeve(sleeve("you", 100e6), { notional: yours, stopOut: r.stopOut }, secondary).gainUsd;
  return {
    id: "auction",
    title: "2. An auction clearing",
    question: "Treasury sells $1,000M of new 10-year notes. Where does it clear, and how much does your fund get?",
    setup: [`The when-issued 10y trades at ${yieldPct(whenIssued)}. Your fund bids competitively: $50M at ${yieldPct(0.04255)}. Two small funds bid non-competitively.`],
    tables: [
      {
        caption: "Bids, lowest yield first",
        head: ["Bidder", "Type", "Yield", "Size", "Awarded"],
        rows: [
          ...nonComp.map((b) => [b.bidder, "non-competitive", "any", usd(b.size, 0), usd(r.awards[b.bidder] ?? 0, 1)]),
          ...comp.map((b) => [b.bidder, "competitive", yieldPct(b.yield), usd(b.size, 0), usd(r.awards[b.bidder] ?? 0, 1)]),
        ],
      },
      {
        caption: "Result",
        head: ["Stop-out", "Tail", "Bid-to-cover", "Filled at the stop-out"],
        rows: [[yieldPct(r.stopOut), bp(r.tailBp, 1), `${num(r.bidToCover)}×`, pct(r.allottedAtHigh, 1)]],
      },
    ],
    steps: [
      "Non-competitive bids fill first and in full: $15M. That leaves $985M for competitive bids.",
      `Competitive bids fill from the lowest yield up: $250M, $300M, and $200M take $750M, leaving $235M.`,
      `At ${yieldPct(0.04255)} there are $300M of bids for $235M, so each is filled ${pct(r.allottedAtHigh, 1)}. That yield is the stop-out.`,
      `Everyone pays the stop-out, including the bidders at lower yields and the non-competitive bidders. Your fund gets ${usd(yours)}.`,
      `The tail is the stop-out less the when-issued yield: ${bp(r.tailBp, 1)}. A positive tail means weak demand; the secondary 10y moves by half the tail for the round.`,
      `The secondary 10y opens at ${yieldPct(secondary, 4)}. Buying at ${yieldPct(r.stopOut)}, a higher yield and so a lower price, is a small gain when trading opens: ${usd(gain, 2)}.`,
    ],
    takeaway: "Bid the highest yield at which you still want the bond. A bid above the stop-out gets nothing, as Dealer E found. A bid below it is filled in full at the stop-out, so a lower yield costs you nothing extra unless enough bidders do the same and pull the stop-out down.",
  };
}

function marginRow(label: string, role: Role, w: SleeveWeights) {
  const K = 100e6;
  const ck = checkAllocation(role, w, K, C0, 1);
  const r = resolveFundRound({ fund: fund(role, K), members: [{ sleeve: sleeve("a", K), target: w }], window: STRESS });
  return {
    r,
    row: [label, usd(ck.marginBuffer), ck.bufferBp === Infinity ? "any" : bp(ck.bufferBp), usd(r.margin.variationMargin), r.margin.met ? "met" : `short ${usd(r.margin.shortfall)}`, r.margin.penaltyPoints ? `−${r.margin.penaltyPoints}` : "0", signedPct(r.fundReturn)],
  };
}

function marginExample(): Example {
  const head = ["Book ($100M)", "Buffer at open", "Absorbs", "Call at worst", "Outcome", "Points", "Return"];
  const p1 = marginRow("30y 144%, 2y 6%", "pension", W({ w30: 1.44, w2: 0.06 }));
  const p2 = marginRow("30y 120%, 2y 30%", "pension", W({ w30: 1.2, w2: 0.3 }));
  const m1 = marginRow("10y 250%, S&P 100%, 2y 30%", "macro", W({ w10: 2.5, equityFutures: 1, w2: 0.3 }));
  const m2 = marginRow("10y 250%, S&P 100%, 2y 60%", "macro", W({ w10: 2.5, equityFutures: 1, w2: 0.6 }));
  return {
    id: "margin",
    title: "3. Margin: a call met and a call missed",
    question: "Yields jump 70 to 90bp in six weeks and stocks fall 16%. Which books can post the cash?",
    setup: [
      "Bonds bought with borrowed money (repo) are pledged as collateral, with a haircut. Futures need initial margin in cash. When positions lose value, the fund must post the loss as variation margin.",
      "The collateral pool is the fund's spare cash plus the 2-year notes it has not pledged, less the haircuts and initial margin it owes. The phone shows it as the margin bar and as the yield rise the pool absorbs.",
      `The call is checked at the worst point of the window. Here the VIX peaks at 42, so a shortfall costs 20 × min(3, max(1, 42/20)) = ${marginShortfallPenalty(42)} points.`,
    ],
    tables: [
      { caption: "Pension funds: 30y bonds partly on repo", head, rows: [p1.row, p2.row] },
      { caption: "Macro funds: levered 10y notes and S&P futures", head, rows: [m1.row, m2.row] },
    ],
    steps: [
      `The first pension book starts with a ${usd(checkAllocation("pension", W({ w30: 1.44, w2: 0.06 }), 100e6, C0).marginBuffer)} pool and faces a ${usd(p1.r.margin.variationMargin)} call at the worst point. It falls short, so 30y bonds are sold there at three times the normal cost.`,
      "The second holds 24 points less of 30y bonds and 24 points more of 2y notes. Its pool covers the call, and nothing is sold.",
      "The macro books are the same story with futures: each futures contract needs cash on a 16% fall, on top of the bond haircuts, which also rise with the VIX.",
      "A forced sale locks in the loss at the worst prices, so the missed call costs more than the penalty points: compare the returns.",
    ],
    takeaway: "Before you submit, read the margin bar as the yield rise your pool absorbs. If a bad week in this market could beat it, add 2-year notes or cut the position.",
  };
}

function bankExample(): Example {
  const K = 100e6;
  const c0 = flat(0.04);
  const win = market("bank", [
    { day: 0, curve: c0, vix: 18 },
    { day: 91, curve: shift(c0, 100), vix: 30 },
  ]);
  const members = () => [{ sleeve: sleeve("a", K), target: W({ w2: 0.7, w10: 0.3 }) }];
  const run = (tag: "afs" | "htm", certain: boolean) =>
    resolveBankRound({ fund: fund("bank", K), members: members(), window: win, bank: { tag, book: [], runCertain: certain, rng: createRng("prep-kit:bank-example"), finalRound: false } });
  const afs = run("afs", true);
  const htm = run("htm", true);
  const htmQuiet = run("htm", false);
  const realized = htm.bank.run?.realizedHtm ?? 0;
  return {
    id: "bank",
    title: "4. A bank's bonds through a selloff and a deposit run",
    question: "A bank holds the benchmark (70% 2y, 30% 10y) when yields rise 100bp. How does booking the bonds as available-for-sale (AFS) or held-to-maturity (HTM) change what it reports?",
    setup: [
      "AFS bonds are marked to market every round: a price fall shows up in the return. HTM bonds are carried at cost: their loss stays hidden, but any HTM bond sold realizes its share of the loss.",
      `Hidden losses make depositors nervous. The chance of a run each round is 5% plus twice the unrealized HTM loss over capital, capped at 50%: here ${pct(bankRunProbability(htmQuiet.bank.unrealized, K), 1)}. A run withdraws 20% of capital, paid from cash, then AFS bonds, then HTM bonds.`,
      "This example forces a run, as an episode tagged as a bank run would.",
    ],
    tables: [
      {
        head: ["", "Booked AFS", "Booked HTM"],
        rows: [
          ["Reported return", signedPct(afs.fundReturn), signedPct(htm.fundReturn)],
          ["Benchmark", signedPct(afs.benchmarkReturn), signedPct(htm.benchmarkReturn)],
          ["Unrealized HTM loss", usd(afs.bank.unrealized), usd(htmQuiet.bank.unrealized)],
          ["Withdrawn in the run", usd(afs.bank.run?.withdrawn ?? 0), usd(htm.bank.run?.withdrawn ?? 0)],
          ["Paid by selling HTM bonds", usd(afs.bank.run?.fromHtm ?? 0), usd(htm.bank.run?.fromHtm ?? 0)],
          ["HTM loss made real", usd(afs.bank.run?.realizedHtm ?? 0), usd(realized)],
        ],
      },
    ],
    steps: [
      `Booked AFS, the bank reports the selloff as it happens: ${signedPct(afs.fundReturn)} against a benchmark of ${signedPct(afs.benchmarkReturn)}. The run is paid from AFS bonds at market value, so it realizes nothing new.`,
      `Booked HTM with no run, the bank reports only its coupon income (${signedPct(htmQuiet.fundReturn)}) and beats the benchmark, while ${usd(-htmQuiet.bank.unrealized)} of loss sits off the books.`,
      `In the run the HTM bank has almost no cash and no AFS bonds, so it pays ${usd(htm.bank.run?.fromHtm ?? 0)} of the withdrawal by selling HTM bonds, and ${usd(-realized)} of the hidden loss becomes real in that round.`,
      "At the end of the game every HTM bond is marked to market, so the hidden loss always comes back. HTM moves the loss in time; it does not remove it.",
    ],
    takeaway: "HTM smooths reported returns, at the cost of a run risk that grows with the hidden loss. Keep some cash or AFS bonds to meet withdrawals, and treat HTM as a decision about timing, not about value.",
  };
}

function pensionExample(): Example {
  const dt = 0.25;
  const y30 = 0.045;
  const c0 = flat(y30);
  const rows = [-100, -50, 0, 50, 100].map((m) => {
    const c1 = shift(c0, m);
    const liab = pensionLiabilityReturn(y30, m * 1e-4, dt);
    const r30 = bondRoundReturn("30y", c0, c1, dt);
    const half = 0.5 * r30 + 0.5 * y30 * dt;
    const levered = 1.3 * r30 - 0.3 * y30 * dt;
    const funded = (r: number) => pct((1 + r) / (1 + liab), 1);
    return [bp(m), signedPct(liab), funded(half), funded(r30), funded(levered)];
  });
  return {
    id: "pension",
    title: "5. A pension's funded status when rates move",
    question: "A pension starts 100% funded: assets equal liabilities. What happens to the funded ratio when the 30-year yield moves?",
    setup: [
      "Pension liabilities are long promises, valued off the 30y yield with a duration of 16. They behave like a long bond: when yields fall, liabilities rise in value. The pension's benchmark is its liability return.",
      "Three asset mixes: half in 30y bonds and half in cash; all in 30y bonds; and 130% in 30y bonds, the extra 30% borrowed in repo.",
    ],
    tables: [{ caption: "Funded ratio after one round (3 months), 30y yield from 4.50%", head: ["30y move", "Liability return", "Half 30y", "All 30y", "130% 30y"], rows }],
    steps: [
      "With half the assets in cash, the pension is short duration against its liabilities: a rally that lifts liabilities leaves it underfunded.",
      "All in 30y bonds is close to a match, but a 30y bond's duration is a little above the liabilities', so the ratio still moves slightly.",
      "The levered book is long duration against its liabilities: it gains funded status when rates fall and loses it when they rise, and its repo adds a margin call in a selloff (example 3).",
      "Your score is your return less the liability return, so a hedged pension that does nothing scores near zero, not badly.",
    ],
    takeaway: "For a pension, risk is a mismatch with the liabilities, not a falling bond price. Hedge first, then take a view with what the mandate leaves you.",
  };
}

function scoringExample(): Example {
  const dt = 0.25;
  const funds: Array<{ name: string; role: Role; r: number; b: number }> = [
    { name: "Macro fund", role: "macro", r: 0.042, b: 0.01 },
    { name: "Bank", role: "bank", r: 0.006, b: 0.002 },
    { name: "Pension", role: "pension", r: -0.03, b: -0.038 },
    { name: "Balanced fund", role: "balanced", r: 0.018, b: 0.024 },
    { name: "Second macro", role: "macro", r: -0.035, b: 0.01 },
  ];
  const z = funds.map((f) => normalizedExcess(f.r, f.b, MANDATES[f.role].tau, dt));
  const p = percentileRanks(z);
  const perRound = 500 / 8;
  const rows = funds.map((f, i) => [f.name, signedPct(f.r, 1), signedPct(f.b, 1), signedPct(f.r - f.b, 1), pct(scaledTau(MANDATES[f.role].tau, dt), 2), num(z[i]!), pct(p[i]!, 0), num(perRound * p[i]!, 1)]);
  const outcome = 432;
  const ranges = [
    { name: "Tight", lo: 420, hi: 428 },
    { name: "Honest", lo: 405, hi: 450 },
    { name: "Very wide", lo: 360, hi: 500 },
  ];
  const fRows = ranges.map((x) => {
    const s = intervalScore(x.lo, x.hi, outcome);
    return [x.name, `${(x.lo / 100).toFixed(2)}% to ${(x.hi / 100).toFixed(2)}%`, `${x.hi - x.lo}bp`, outcome < x.lo ? `${x.lo - outcome}bp` : outcome > x.hi ? `${outcome - x.hi}bp` : "0", num(s, 0)];
  });
  const fp = percentileRanks(ranges.map((x) => intervalScore(x.lo, x.hi, outcome)), false);
  const steady = [0.4, 0.5, 0.3, 0.6, 0.4, 0.5];
  const lucky = [-0.2, 3.1, -0.4, 0.1, -0.3, 0.2];
  const ir = (e: number[]) => num(shrunkInformationRatio(e));
  return {
    id: "scoring",
    title: "6. Scoring: from return to points",
    question: "Five funds finish a 3-month round. How do their returns become points, and how is a forecast range scored?",
    setup: [
      "Each fund's return is measured against its benchmark and divided by its role's risk budget τ, so a bank and a macro fund that use the same share of their room score the same. The result, the normalized excess, is ranked across the whole market.",
      `In an 8-round game each round is worth 500 / 8 = ${num(perRound, 1)} points, times the fund's percentile.`,
    ],
    tables: [
      { caption: "Round points", head: ["Fund", "Return", "Benchmark", "Excess", "τ", "Normalized", "Percentile", "Points"], rows },
      { caption: `Forecast ranges for the 10y; it ends at ${(outcome / 100).toFixed(2)}%`, head: ["Range", "From and to", "Width", "Miss", "Interval score"], rows: fRows },
      {
        caption: "Consistency over six rounds (normalized excess each round)",
        head: ["Fund", "Rounds", "IR*"],
        rows: [
          ["Steady", steady.map((x) => num(x, 1)).join(", "), ir(steady)],
          ["One lucky round", lucky.map((x) => num(x, 1)).join(", "), ir(lucky)],
        ],
      },
    ],
    steps: [
      "The second macro fund lost 4.5% against cash. With τ of 6%, that is a normalized −0.75: a bad round, but not a catastrophe, because a macro fund is expected to take large swings.",
      "The pension lost 3.0%, but its liabilities lost 3.8%. It beat its benchmark by 0.8%, which is a larger share of its small τ than the macro fund's 3.2% is of its large one, so it ranks close behind.",
      `A forecast is scored as width plus 10 times any miss, in basis points (lower is better). The tight range misses by 4bp and scores ${num(intervalScore(420, 428, outcome), 0)}; the honest range contains the outcome and scores its width, ${num(intervalScore(405, 450, outcome), 0)}. Ranked among the three, the honest range comes first and earns ${num(forecastRoundPoints(fp[1]!, 8), 1)} of the ${num(200 / 8, 1)} forecast points a round is worth.`,
      "Over the session, 300 points go to consistency, IR*: the average normalized excess divided by its volatility, with a floor so that sitting in cash does not score infinitely well. One lucky round barely moves it.",
    ],
    takeaway: "Use your risk budget, not someone else's: points come from beating your own benchmark relative to your role's τ. Give a forecast range you believe holds 80% of the time; misses cost ten times as much as width.",
  };
}

function penaltyExample(): Example {
  const K = 100e6;
  const thin = W({ w10: 3, w2: 0.1 });
  const sized = W({ w10: 3, w2: 0.3 });
  const run = (w: SleeveWeights) => resolveFundRound({ fund: fund("macro", K), members: [{ sleeve: sleeve("a", K), target: w }], window: STRESS });
  const a = run(thin);
  const b = run(sized);
  const ckA = checkAllocation("macro", thin, K, C0);
  const ckB = checkAllocation("macro", sized, K, C0);
  // Team treasury: two members of $50M each. One runs the trade, one holds 2y notes.
  const half = K / 2;
  const trader = W({ w10: 4.4, w2: 0.1 });
  const solo = resolveFundRound({ fund: fund("macro", half), members: [{ sleeve: sleeve("t", half), target: trader }], window: STRESS });
  const team = resolveFundRound({
    fund: fund("macro", K),
    members: [
      { sleeve: sleeve("t", half), target: trader },
      { sleeve: sleeve("q", half), target: W({ w2: 1 }) },
    ],
    window: STRESS,
  });
  const limit = activeDrawdownLimit("macro");
  const path = [1, 1.15, 1.25, 0.94];
  const peaks = path.map((_, i) => Math.max(...path.slice(0, i + 1)));
  return {
    id: "penalties",
    title: "7. Avoiding penalties",
    question: "Three habits that keep a good trade from costing points: size to the margin bar, keep a treasury, and trim after gains.",
    setup: ["The market is the stress window from example 3: yields up 70bp on the 10y at the worst point and the VIX at 42."],
    tables: [
      {
        caption: "Sizing to the margin bar: macro fund, $100M, 300% in 10y notes on repo",
        head: ["Book", "Margin bar absorbs", "Outcome", "Points", "Return"],
        rows: [
          ["2y notes 10%", bp(ckA.bufferBp), a.margin.met ? "met" : `short ${usd(a.margin.shortfall)}`, a.margin.penaltyPoints ? `−${a.margin.penaltyPoints}` : "0", signedPct(a.fundReturn)],
          ["2y notes 30%", bp(ckB.bufferBp), b.margin.met ? "met" : `short ${usd(b.margin.shortfall)}`, b.margin.penaltyPoints ? `−${b.margin.penaltyPoints}` : "0", signedPct(b.fundReturn)],
        ],
      },
      {
        caption: "A team treasury: the margin pool is shared across the fund",
        head: ["Fund", "Trader's share", "Treasury share", "Outcome", "Points"],
        rows: [
          ["Trader alone ($50M)", "10y 440%, 2y 10%", "none", solo.margin.met ? "met" : `short ${usd(solo.margin.shortfall)}`, solo.margin.penaltyPoints ? `−${solo.margin.penaltyPoints}` : "0"],
          ["Team of two ($100M)", "10y 440%, 2y 10%", "2y 100%", team.margin.met ? "met" : `short ${usd(team.margin.shortfall)}`, team.margin.penaltyPoints ? `−${team.margin.penaltyPoints}` : "0"],
        ],
      },
      {
        caption: `Drawdown stop for a macro fund (stop at ${pct(limit, 0)} below the active peak)`,
        head: ["Round", "Active index", "Peak", "Below peak", "Stop"],
        rows: path.map((x, i) => [String(i), num(x, 2), num(peaks[i]!, 2), pct(drawdown(peaks[i]!, x), 1), i > 0 && hitsDrawdownStop(peaks[i]!, x, limit) ? "yes: half capital, −20" : "no"]),
      },
    ],
    steps: [
      `The same 10y bet with 10% in 2y notes absorbs about ${bp(ckA.bufferBp)} of yield rise; with 30% it absorbs ${bp(ckB.bufferBp)}. Only the second survives a 70bp week without a forced sale.`,
      "The margin pool is the fund's, not the member's. On a team, one member can hold 2y notes as a treasury while another runs the trade, and the trade is margined from the whole pool. Alone, the same trade falls short.",
      `The drawdown stop is measured from the active peak, not from the start. After two good rounds the index is ${num(path[2]!, 2)}; a loss to ${num(path[3]!, 2)} is only ${pct(1 - path[3]!, 0)} below the start but ${pct(drawdown(path[2]!, path[3]!), 1)} below the peak, which trips the stop.`,
      "Trimming after a gain lowers the size of the next loss against a peak that has moved up. Taking profit is also risk management.",
    ],
    takeaway: "Penalties come from sizing, not from being wrong. Read the margin bar before you submit, keep a treasury on a team, and cut size after a run of gains.",
  };
}

export function workedExamples(): Example[] {
  return [bondExample(), auctionExample(), marginExample(), bankExample(), pensionExample(), scoringExample(), penaltyExample()];
}
