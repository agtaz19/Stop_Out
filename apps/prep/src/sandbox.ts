import {
  activeDrawdownLimit,
  applyTailImpact,
  auctionMarketState,
  type Award,
  awardedSleeve,
  type AllocationCheck,
  benchmarkWeights,
  botForecast,
  botTarget,
  type BotView,
  checkAllocation,
  createRng,
  drawFundSize,
  forecastRoundPoints,
  type FundRoundResult,
  type FundState,
  intervalScore,
  type MarketWindow,
  NO_POSITIONS,
  offeringSize,
  percentileRanks,
  type PlayerAuctionBid,
  type Regime,
  resolveBankRound,
  resolveFundRound,
  type Role,
  runRoundAuction,
  type SleeveState,
  type SleeveWeights,
  STRATEGIES,
  stressMultiplier,
  type Tier,
  validateAuctionBid,
  whenIssuedFor,
  windowEnd,
  windowStart,
} from "@stop-out/engine";
import { practiceWindow } from "./windows.ts";

/**
 * The desk prep sandbox: one fund through one practice window, priced by
 * the same engine functions the game server calls. The fund is ranked
 * against a fixed field of 40 bot funds (every role and tier) on the same
 * window, so the percentile and points read the way they would in a game.
 */
export interface SandboxInput {
  role: Role;
  tier: Tier;
  /** Fund size; default the middle of the tier's band. */
  capital?: number;
  regime: Regime;
  /** What the fund holds for the round, after any auction award is added. */
  weights: SleeveWeights;
  /** Banks only: how this round's new bond purchases are booked. */
  bankTag?: "afs" | "htm";
  /** The fund's 80% range for the 10y at the window end, in decimal yield. */
  forecast?: { lower: number; upper: number } | null;
  /** A 10y auction bid; an award is added to the 10y weight. */
  auction?: { mode: "competitive"; bids: Array<{ yield: number; size: number }> } | { mode: "noncompetitive"; size: number } | null;
  /** Session length used to turn a percentile into points (default 8). */
  rounds?: number;
}

export const TIER_DEFAULT: Readonly<Record<Tier, number>> = { small: 12e6, mid: 90e6, large: 500e6 };

export interface SandboxAuction {
  ok: boolean;
  violations: string[];
  offering: number;
  whenIssued: number;
  stopOut: number;
  tailBp: number;
  bidToCover: number;
  award: number;
  entryGainUsd: number;
  tailImpactBp: number;
}

export interface SandboxResult {
  regime: Regime;
  capital: number;
  label: string;
  note: string;
  /** Checked on the weights the fund would hold (after any award). */
  check: AllocationCheck;
  held: SleeveWeights;
  auction: SandboxAuction | null;
  /** Null when the weights break the mandate: the phone would not accept them. */
  round: SandboxRound | null;
  forecast: { outcome: number; intervalScoreBp: number; percentile: number; points: number } | null;
  field: number;
}

export interface SandboxRound {
  fundReturn: number;
  benchmarkReturn: number;
  normalizedExcess: number;
  pnlUsd: { w2: number; w10: number; w30: number; equityFutures: number; steepener: number; cash: number; repo: number; tradingCost: number };
  totalPnlUsd: number;
  tradingCostUsd: number;
  forcedSaleCostUsd: number;
  awardGainUsd: number;
  margin: FundRoundResult["margin"];
  activeReturn: number;
  drawdownLimit: number;
  drawdownStop: boolean;
  blowUp: boolean;
  penaltyPoints: number;
  /** excessIfMarked: the round's excess return had the HTM bonds been marked to market, as they are at the end of the game. */
  bank: { unrealized: number; runProbability: number; run: boolean; realizedHtm: number; excessIfMarked: number } | null;
  percentile: number;
  rank: number;
  roundPoints: number;
  perRound: number;
}

const ROLES: readonly Role[] = ["macro", "bank", "pension", "balanced"];
const TIERS: readonly Tier[] = ["small", "mid", "small", "mid", "large"];
const FIELD_SIZE = 40;

const sleeveOf = (memberId: string, capital: number, weights: SleeveWeights = NO_POSITIONS): SleeveState => ({
  memberId,
  capital,
  weights,
  index: 1,
  peak: 1,
  activeIndex: 1,
  activePeak: 1,
  halfCapital: false,
});

const fundOf = (fundId: string, role: Role, tier: Tier, capital: number): FundState => ({ fundId, role, tier, originalCapital: capital, index: 1, peak: 1 });

function resolve(fund: FundState, sleeve: SleeveState, target: SleeveWeights, window: MarketWindow, tag: "afs" | "htm", seed: string, award?: Award) {
  const members = [award ? { sleeve, target, award } : { sleeve, target }];
  if (fund.role === "bank") {
    return resolveBankRound({ fund, members, window, bank: { tag, book: [], runCertain: false, rng: createRng(`${seed}:bank`), finalRound: false } });
  }
  return resolveFundRound({ fund, members, window });
}

interface FieldFund {
  fundId: string;
  role: Role;
  tier: Tier;
  capital: number;
  target: SleeveWeights;
  forecast: { lower: number; upper: number };
}

/** The bot field for a window: fixed seeds, so it never changes between runs. */
function field(regime: Regime, window: MarketWindow): FieldFund[] {
  const s = windowStart(window);
  const signal: 1 | -1 = windowEnd(window).curve["10y"] >= s.curve["10y"] ? 1 : -1;
  const out: FieldFund[] = [];
  for (let i = 0; i < FIELD_SIZE; i += 1) {
    const rng = createRng(`prep-kit:${regime}:field:${i}`);
    const role = ROLES[i % ROLES.length]!;
    const tier = TIERS[i % TIERS.length]!;
    const capital = drawFundSize(tier, rng.next());
    const strategy = STRATEGIES[(i * 7) % STRATEGIES.length]!;
    const view: BotView = { role, curve: s.curve, lastTenYearChangeBp: 0, dtYears: window.dtYears, signal, rng, stress: stressMultiplier(s.vix) };
    out.push({ fundId: `bot-${i}`, role, tier, capital, target: botTarget(strategy, view, capital, 0.1 * rng.normal()), forecast: botForecast(strategy, view) });
  }
  return out;
}

const add = (a: SleeveWeights, b: SleeveWeights): SleeveWeights => ({
  w2: a.w2 + b.w2,
  w10: a.w10 + b.w10,
  w30: a.w30 + b.w30,
  equityFutures: a.equityFutures + b.equityFutures,
  steepener: a.steepener + b.steepener,
});

export function runSandbox(input: SandboxInput): SandboxResult {
  const p = practiceWindow(input.regime);
  const capital = input.capital ?? TIER_DEFAULT[input.tier];
  const rounds = input.rounds ?? 8;
  const tag = input.bankTag ?? "afs";
  const bots = field(input.regime, p.window);
  let window = p.window;
  const start = windowStart(window);
  const stress = stressMultiplier(start.vix);

  // Auction: the fund's bid clears against the seeded market agents.
  let auction: SandboxAuction | null = null;
  let award: Award | undefined;
  let held = input.weights;
  if (input.auction) {
    const whenIssued = whenIssuedFor(window);
    const offering = offeringSize(capital + bots.reduce((x, b) => x + b.capital, 0));
    const bid: PlayerAuctionBid = input.auction.mode === "noncompetitive" ? { fundId: "you", mode: "noncompetitive", size: input.auction.size } : { fundId: "you", mode: "competitive", bids: input.auction.bids };
    const v = validateAuctionBid(bid, { role: input.role, tier: input.tier, capital, holdings: NO_POSITIONS, curve: start.curve, whenIssued, offering, largeFunds: input.tier === "large" ? 1 : 0 });
    const run = runRoundAuction({
      offering,
      whenIssued,
      playerBids: v.ok ? [{ tier: input.tier, bid }] : [],
      agentState: auctionMarketState(window, { lastTenYearChangeBp: 0 }),
      rng: createRng(`prep-kit:${input.regime}:auction`),
    });
    const stopOut = Number.isNaN(run.result.stopOut) ? whenIssued : run.result.stopOut;
    const notional = run.playerAwards.you ?? 0;
    window = applyTailImpact(window, run.tailImpactBp);
    let entryGainUsd = 0;
    if (notional > 0) {
      award = { notional, stopOut };
      const a = awardedSleeve(sleeveOf("you", capital), award, windowStart(window).curve["10y"]);
      entryGainUsd = a.gainUsd;
      held = add(input.weights, a.sleeve.weights);
    }
    auction = {
      ok: v.ok,
      violations: v.violations,
      offering,
      whenIssued,
      stopOut,
      tailBp: Number.isNaN(run.result.tailBp) ? 0 : run.result.tailBp,
      bidToCover: run.result.bidToCover,
      award: notional,
      entryGainUsd,
      tailImpactBp: run.tailImpactBp,
    };
  }

  const check = checkAllocation(input.role, held, capital, windowStart(window).curve, stress);
  const base = { regime: input.regime, capital, label: p.label, note: p.note, check, held, auction, field: bots.length + 1 };
  if (!check.ok) return { ...base, round: null, forecast: null };

  const mine = resolve(fundOf("you", input.role, input.tier, capital), sleeveOf("you", capital), held, window, tag, `prep-kit:${input.regime}:you`, award);
  const others = bots.map((b) => resolve(fundOf(b.fundId, b.role, b.tier, b.capital), sleeveOf(b.fundId, b.capital), b.target, window, "afs", `prep-kit:${input.regime}:${b.fundId}`));
  const scores = [mine.normalizedExcess, ...others.map((r) => r.normalizedExcess)];
  const percentile = percentileRanks(scores)[0]!;
  const rank = 1 + scores.filter((x) => x > mine.normalizedExcess).length;
  const m = mine.members[0]!;
  const c = m.components;
  const bank = "bank" in mine ? (mine as ReturnType<typeof resolveBankRound>).bank : null;
  const pnl = {
    w2: c.bonds["2y"] * capital,
    w10: c.bonds["10y"] * capital,
    w30: c.bonds["30y"] * capital,
    equityFutures: c.equityFutures * capital,
    steepener: c.steepener * capital,
    cash: c.cash * capital,
    repo: c.repo * capital,
    tradingCost: c.tradingCost * capital,
  };
  const perRound = 500 / rounds;
  const round: SandboxRound = {
    fundReturn: mine.fundReturn,
    benchmarkReturn: mine.benchmarkReturn,
    normalizedExcess: mine.normalizedExcess,
    pnlUsd: pnl,
    totalPnlUsd: mine.capitalEnd - mine.capitalStart,
    tradingCostUsd: m.tradingCostUsd,
    forcedSaleCostUsd: m.forcedSaleCostUsd,
    awardGainUsd: m.awardGainUsd,
    margin: mine.margin,
    activeReturn: mine.fundReturn - mine.benchmarkReturn,
    drawdownLimit: activeDrawdownLimit(input.role),
    drawdownStop: m.drawdownStop,
    blowUp: mine.blowUp !== null,
    penaltyPoints: mine.penaltyPoints,
    bank: bank
      ? {
          unrealized: bank.unrealized,
          runProbability: bank.runProbability,
          run: bank.run !== null,
          realizedHtm: bank.run?.realizedHtm ?? 0,
          excessIfMarked: mine.fundReturn - mine.benchmarkReturn + bank.unrealized / mine.capitalStart,
        }
      : null,
    percentile,
    rank,
    roundPoints: perRound * percentile,
    perRound,
  };

  let forecast: SandboxResult["forecast"] = null;
  if (input.forecast) {
    const outcome = windowEnd(window).curve["10y"];
    const score = (f: { lower: number; upper: number }) => intervalScore(f.lower / 1e-4, f.upper / 1e-4, outcome / 1e-4);
    const all = [score(input.forecast), ...bots.map((b) => score(b.forecast))];
    const fp = percentileRanks(all, false)[0]!;
    forecast = { outcome, intervalScoreBp: all[0]!, percentile: fp, points: forecastRoundPoints(fp, rounds) };
  }
  return { ...base, round, forecast };
}

/** The role's benchmark weights: a sensible place to start in the sandbox. */
export const startingWeights = (role: Role): SleeveWeights => benchmarkWeights(role);
