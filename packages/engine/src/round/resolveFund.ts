import { BP } from "../core/units.ts";
import { type MarketDay, type MarketWindow, peakVix, windowEnd, windowStart, yearsSinceStart } from "../market/window.ts";
import { parBondRoundReturn } from "../pricing/bond.ts";
import { stressMultiplier, tradedNotional, tradingCostUsd } from "../pricing/costs.ts";
import { type BondTenor, type SleeveRoundResult, type SleeveWeights, sleeveRoundReturn, steepenerLegDv01 } from "../pricing/instruments.ts";
import { TENORS, yieldAt } from "../pricing/curve.ts";
import { benchmarkReturn } from "../roles/benchmarks.ts";
import { MANDATES, type Role, steepenerLegNotionals } from "../roles/mandates.ts";
import {
  BLOW_UP_PENALTY,
  DRAWDOWN_STOP_PENALTY,
  activeDrawdownLimit,
  hitsDrawdownStop,
  isBlowUp,
  relaunch,
  type Tier,
} from "../risk/limits.ts";
import { assessMarginCall, bufferUsd, haircutRate, initialMarginUsd, REPO_HAIRCUT, variationMarginUsd } from "../risk/margin.ts";
import { normalizedExcess } from "../scoring/fundScore.ts";
import { type Award, awardedSleeve } from "../auctions/roundAuction.ts";

export type Instrument = keyof SleeveWeights;
const INSTRUMENTS: readonly Instrument[] = ["w2", "w10", "w30", "equityFutures", "steepener"];
const BOND_OF: Record<"w2" | "w10" | "w30", BondTenor> = { w2: "2y", w10: "10y", w30: "30y" };
/** Forced-sale order: futures and the steepener first, then bonds from the longest maturity down. */
const BOND_SALE_ORDER: ReadonlyArray<"w30" | "w10" | "w2"> = ["w30", "w10", "w2"];

export interface EngineParams {
  repoSpreadBp: Readonly<Record<Tier, number>>;
  halfSpreadBp: Readonly<Record<Instrument, number>>;
  liquidityUsd: number;
  etaBp: number;
  forcedSaleMultiple: number;
  /** Repo haircut by tenor at a VIX of 20 or below; scaled up with VIX. */
  repoHaircut: Readonly<Record<"w2" | "w10" | "w30", number>>;
}

export const DEFAULT_PARAMS: EngineParams = {
  repoSpreadBp: { small: 75, mid: 40, large: 15 },
  halfSpreadBp: { w2: 0.5, w10: 1.5, w30: 3.0, equityFutures: 0.5, steepener: 1.0 },
  liquidityUsd: 2e9,
  etaBp: 10,
  forcedSaleMultiple: 3,
  repoHaircut: { ...REPO_HAIRCUT },
};

export const NO_POSITIONS: SleeveWeights = { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 };

/** One member's share of a fund (a solo fund has one). */
export interface SleeveState {
  memberId: string;
  capital: number;
  /** Weights held coming into the round, after drift. */
  weights: SleeveWeights;
  /** Return index (like NAV per unit) and its running peak. */
  index: number;
  peak: number;
  /**
   * Active return index (compounding the member's return less the
   * benchmark's) and its running peak; the drawdown stop uses these.
   */
  activeIndex: number;
  activePeak: number;
  /** Set by a drawdown stop: only half the capital may be deployed this round. */
  halfCapital: boolean;
}

export interface FundState {
  fundId: string;
  role: Role;
  tier: Tier;
  /** Starting capital of the current fund (Fund II after a relaunch). */
  originalCapital: number;
  index: number;
  peak: number;
}

export interface FundRoundInput {
  fund: FundState;
  /**
   * `award` is the member's share of 10s won at this round's auction. It lands
   * before trading opens, so `target` is measured against capital that
   * already includes the award's entry gain.
   */
  members: ReadonlyArray<{ sleeve: SleeveState; target: SleeveWeights; award?: Award }>;
  window: MarketWindow;
  params?: EngineParams;
}

export interface MarginOutcome {
  worstDate: string | null;
  variationMargin: number;
  buffer: number;
  met: boolean;
  shortfall: number;
  penaltyPoints: number;
  /** Cash the fund could raise by closing everything at the worst point. */
  liquidationValue: number;
  /** Fraction of each instrument closed by forced sales, fund-wide. */
  forcedFractions: Partial<Record<Instrument, number>>;
}

export interface MemberRoundResult {
  memberId: string;
  return: number;
  capitalEnd: number;
  appliedWeights: SleeveWeights;
  tradingCostUsd: number;
  forcedSaleCostUsd: number;
  /** Market value of awarded bonds over their par cost when trading opens. */
  awardGainUsd: number;
  components: SleeveRoundResult["components"];
  drawdownStop: boolean;
  next: SleeveState;
}

export interface FundRoundResult {
  fundId: string;
  fundReturn: number;
  benchmarkReturn: number;
  normalizedExcess: number;
  capitalStart: number;
  capitalEnd: number;
  margin: MarginOutcome;
  drawdownStops: number;
  blowUp: { capital: number; tier: Tier } | null;
  penaltyPoints: number;
  members: MemberRoundResult[];
  next: FundState;
}

const scale = (w: SleeveWeights, k: number): SleeveWeights => ({
  w2: w.w2 * k, w10: w.w10 * k, w30: w.w30 * k, equityFutures: w.equityFutures * k, steepener: w.steepener * k,
});

interface PathPnl {
  bonds: Record<"w2" | "w10" | "w30", number>;
  equityFutures: number;
  steepener: number;
}

/** Mark-to-market P&L of a sleeve's positions on one day of the window. */
function pnlOnDay(w: SleeveWeights, K: number, win: MarketWindow, day: MarketDay): PathPnl {
  const s = windowStart(win);
  const tau = yearsSinceStart(win, day.date);
  const bond = (key: "w2" | "w10" | "w30"): number => {
    if (w[key] === 0 || tau <= 0) return 0;
    const n = TENORS[BOND_OF[key]];
    return w[key] * K * parBondRoundReturn(n, tau, s.curve[BOND_OF[key]], yieldAt(day.curve, n - tau));
  };
  let equityFutures = 0;
  if (w.equityFutures !== 0) {
    if (s.equity === null || day.equity === null) throw new Error(`${win.id}: equity futures held but the window has no equity data`);
    equityFutures = w.equityFutures * K * (day.equity / s.equity - 1);
  }
  const steepener =
    w.steepener === 0
      ? 0
      : (steepenerLegDv01(w.steepener, K) / BP) * (day.curve["10y"] - s.curve["10y"] - (day.curve["2y"] - s.curve["2y"]));
  return { bonds: { w2: bond("w2"), w10: bond("w10"), w30: bond("w30") }, equityFutures, steepener };
}

/**
 * Resolve one fund's round (spec: Engine spec, Instrument returns; Margin
 * calls and stop-outs; Fund blow-up and relaunch):
 *
 * 0. Land auction awards at the stop-out, valued at the secondary 10y.
 * 1. Apply each member's target (halved after a drawdown stop) and charge
 *    trading costs on the change from drifted weights.
 * 2. Mark every day of the window; take the fund's worst variation margin,
 *    pooled across members, against the pooled buffer.
 * 3. On a shortfall, close futures and the steepener, then sell bonds from
 *    the longest maturity down, at worst-point prices with triple costs.
 * 4. Price the round, update return indices, apply drawdown stops, test for
 *    a blow-up, and score the fund against its benchmark.
 *
 * Simplifications in v1: proceeds of forced sales are not reinvested for
 * the rest of the window, and futures financing is ignored at the worst point.
 */
export function resolveFundRound(input: FundRoundInput): FundRoundResult {
  const p = input.params ?? DEFAULT_PARAMS;
  const win = input.window;
  const start = windowStart(win);
  const end = windowEnd(win);
  const role = input.fund.role;
  const tier = input.fund.tier;
  const startStress = stressMultiplier(start.vix);
  const vixPeak = peakVix(win);
  const forcedStress = stressMultiplier(vixPeak);
  if (input.members.length === 0) throw new Error(`${input.fund.fundId}: a fund needs at least one member`);

  // 1. Applied weights and trading costs.
  const members = input.members.map(({ sleeve: original, target, award }) => {
    const entry = award ? awardedSleeve(original, award, start.curve["10y"]) : { sleeve: original, gainUsd: 0 };
    const sleeve = entry.sleeve;
    const applied = sleeve.halfCapital ? scale(target, 0.5) : target;
    const K = sleeve.capital;
    const tradingCost = INSTRUMENTS.reduce(
      (sum, i) =>
        sum +
        tradingCostUsd({
          notional: tradedNotional(sleeve.weights[i], applied[i], K),
          halfSpreadBp: p.halfSpreadBp[i],
          stress: startStress,
          liquidityUsd: p.liquidityUsd,
          etaBp: p.etaBp,
        }),
      0,
    );
    const cash = 1 - applied.w2 - applied.w10 - applied.w30;
    const im = initialMarginUsd(applied.equityFutures * K, steepenerLegNotionals(applied.steepener, K, start.curve));
    return { original, sleeve, applied, K, tradingCost, cash, im, awardGain: entry.gainUsd };
  });

  // 2. Pooled margin at the worst point of the path. The whole bond book is
  // financed in repo at a haircut and the fund keeps its cash, so the buffer
  // is capital less haircuts and initial margin; haircuts rise with VIX.
  const BONDS = ["w2", "w10", "w30"] as const;
  const bondNotional = (key: (typeof BONDS)[number]) => members.reduce((s, m) => s + Math.abs(m.applied[key]) * m.K, 0);
  const haircutsAt = (stress: number) => BONDS.reduce((s, k) => s + haircutRate(p.repoHaircut[k], stress) * bondNotional(k), 0);
  const capitalTotal = members.reduce((s, m) => s + m.K, 0);
  const imTotal = members.reduce((s, m) => s + m.im, 0);
  const haircutsStart = haircutsAt(startStress);
  const buffer = bufferUsd(capitalTotal, haircutsStart, imTotal);

  let worstDay: MarketDay | null = null;
  let worstM = 0;
  for (const day of win.days.slice(1)) {
    let fut = 0, bonds = 0;
    for (const m of members) {
      const pnl = pnlOnDay(m.applied, m.K, win, day);
      fut += pnl.equityFutures + pnl.steepener;
      bonds += pnl.bonds.w2 + pnl.bonds.w10 + pnl.bonds.w30;
    }
    const M = variationMarginUsd(fut, bonds, haircutsAt(stressMultiplier(day.vix)) - haircutsStart);
    if (M > worstM) {
      worstM = M;
      worstDay = day;
    }
  }
  const call = assessMarginCall(worstM, buffer, vixPeak);

  // 3. Forced sales to cover a shortfall: closing a position releases the
  // margin posted on it (initial margin, or the haircut at the window's peak).
  const bondSaleCapacity = (key: (typeof BONDS)[number]) => haircutRate(p.repoHaircut[key], forcedStress) * bondNotional(key);
  const liquidationValue = imTotal + BOND_SALE_ORDER.reduce((s, k) => s + bondSaleCapacity(k), 0);
  const forced: Partial<Record<Instrument, number>> = {};
  if (call.shortfall > 0) {
    let need = call.shortfall;
    if (imTotal > 0) {
      const f = Math.min(1, need / imTotal);
      forced.equityFutures = f;
      forced.steepener = f;
      need -= f * imTotal;
    }
    for (const key of BOND_SALE_ORDER) {
      if (need <= 0) break;
      const cap = bondSaleCapacity(key);
      if (cap <= 0) continue;
      const f = Math.min(1, need / cap);
      forced[key] = f;
      need -= f * cap;
    }
  }

  // 4. Price the round for each member.
  const benchmark = benchmarkReturn(role, win);
  const equity =
    start.equity !== null && end.equity !== null ? { s0: start.equity, s1: end.equity, dividends: win.equityDividends } : null;
  const results: MemberRoundResult[] = members.map((m) => {
    const base = sleeveRoundReturn({
      weights: m.applied,
      capital: m.K,
      start: start.curve,
      end: end.curve,
      dtYears: win.dtYears,
      equity,
      repoSpreadBp: p.repoSpreadBp[tier],
      tradingCostUsd: m.tradingCost,
    });
    let total = base.total;
    let forcedCost = 0;
    if (worstDay && Object.keys(forced).length > 0) {
      const atWorst = pnlOnDay(m.applied, m.K, win, worstDay);
      const endContribution: Record<Instrument, number> = {
        w2: base.components.bonds["2y"], w10: base.components.bonds["10y"], w30: base.components.bonds["30y"],
        equityFutures: base.components.equityFutures, steepener: base.components.steepener,
      };
      const worstContribution: Record<Instrument, number> = {
        w2: atWorst.bonds.w2 / m.K, w10: atWorst.bonds.w10 / m.K, w30: atWorst.bonds.w30 / m.K,
        equityFutures: atWorst.equityFutures / m.K, steepener: atWorst.steepener / m.K,
      };
      for (const i of INSTRUMENTS) {
        const f = forced[i] ?? 0;
        if (f === 0 || m.applied[i] === 0) continue;
        total += f * (worstContribution[i] - endContribution[i]);
        forcedCost += tradingCostUsd({
          notional: f * Math.abs(m.applied[i]) * m.K,
          halfSpreadBp: p.halfSpreadBp[i],
          stress: forcedStress,
          liquidityUsd: p.liquidityUsd,
          etaBp: p.etaBp,
          forcedMultiple: p.forcedSaleMultiple,
        });
      }
      total -= forcedCost / m.K;
    }

    const capitalEnd = m.K * (1 + total);
    // The member's return counts the award's entry gain: it runs from capital before the award.
    const memberReturn = capitalEnd / m.original.capital - 1;
    const index = m.sleeve.index * (1 + memberReturn);
    const peak = Math.max(m.sleeve.peak, index);
    const activeIndex = m.sleeve.activeIndex * (1 + memberReturn - benchmark);
    const activePeak = Math.max(m.sleeve.activePeak, activeIndex);
    const stop = hitsDrawdownStop(activePeak, activeIndex, activeDrawdownLimit(role));

    // Positions drift with their own returns; forced sales close their share.
    const growth: Record<Instrument, number> = {
      w2: base.components.bonds["2y"] / (m.applied.w2 || 1),
      w10: base.components.bonds["10y"] / (m.applied.w10 || 1),
      w30: base.components.bonds["30y"] / (m.applied.w30 || 1),
      equityFutures: equity ? equity.s1 / equity.s0 - 1 : 0,
      steepener: 0,
    };
    const drifted = {} as Record<Instrument, number>;
    for (const i of INSTRUMENTS) {
      const kept = m.applied[i] * (1 - (forced[i] ?? 0));
      drifted[i] = i === "steepener" ? kept : (kept * (1 + growth[i])) / (1 + total);
    }

    return {
      memberId: m.sleeve.memberId,
      return: memberReturn,
      capitalEnd,
      appliedWeights: m.applied,
      tradingCostUsd: m.tradingCost,
      forcedSaleCostUsd: forcedCost,
      awardGainUsd: m.awardGain,
      components: base.components,
      drawdownStop: stop,
      next: { memberId: m.sleeve.memberId, capital: capitalEnd, weights: drifted, index, peak, activeIndex, activePeak, halfCapital: stop },
    };
  });

  const capitalStart = members.reduce((s, m) => s + m.original.capital, 0);
  const capitalEnd = results.reduce((s, r) => s + r.capitalEnd, 0);
  const fundReturn = capitalEnd / capitalStart - 1;
  const fundIndex = input.fund.index * (1 + fundReturn);
  const fundPeak = Math.max(input.fund.peak, fundIndex);
  const blewUp = isBlowUp(fundPeak, fundIndex, call.shortfall, liquidationValue);
  const drawdownStops = results.filter((r) => r.drawdownStop).length;

  let next: FundState = { ...input.fund, index: fundIndex, peak: fundPeak };
  let blowUp: FundRoundResult["blowUp"] = null;
  if (blewUp) {
    blowUp = relaunch(input.fund.originalCapital);
    next = { ...input.fund, tier: blowUp.tier, originalCapital: blowUp.capital, index: 1, peak: 1 };
    const seedEach = blowUp.capital / results.length;
    for (const r of results) {
      r.next = { memberId: r.memberId, capital: seedEach, weights: NO_POSITIONS, index: 1, peak: 1, activeIndex: 1, activePeak: 1, halfCapital: false };
    }
  }

  return {
    fundId: input.fund.fundId,
    fundReturn,
    benchmarkReturn: benchmark,
    normalizedExcess: normalizedExcess(fundReturn, benchmark, MANDATES[role].tau, win.dtYears),
    capitalStart,
    capitalEnd,
    margin: {
      worstDate: worstDay?.date ?? null,
      variationMargin: worstM,
      buffer,
      met: call.met,
      shortfall: call.shortfall,
      penaltyPoints: call.penaltyPoints,
      liquidationValue,
      forcedFractions: forced,
    },
    drawdownStops,
    blowUp,
    penaltyPoints: call.penaltyPoints + drawdownStops * DRAWDOWN_STOP_PENALTY + (blewUp ? BLOW_UP_PENALTY : 0),
    members: results,
    next,
  };
}
