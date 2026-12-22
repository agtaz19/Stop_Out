import type { Rng } from "../core/rng.ts";
import { type MarketWindow, windowEnd, windowStart } from "../market/window.ts";
import { stressMultiplier, tradingCostUsd } from "../pricing/costs.ts";
import type { BondTenor, SleeveWeights } from "../pricing/instruments.ts";
import {
  ageHtmBook,
  bookHtmPurchases,
  type DepositRunResult,
  executeDepositRun,
  finalHtmMark,
  type HtmBook,
  type HtmLot,
  htmBookValue,
  htmIncome,
  htmUnrealized,
} from "../roles/bankBook.ts";
import { bankRunProbability } from "../roles/events.ts";
import { MANDATES } from "../roles/mandates.ts";
import { awardedSleeve } from "../auctions/roundAuction.ts";
import { BLOW_UP_PENALTY, isBlowUp, relaunch } from "../risk/limits.ts";
import { normalizedExcess } from "../scoring/fundScore.ts";
import {
  DEFAULT_PARAMS,
  type FundRoundInput,
  type FundRoundResult,
  NO_POSITIONS,
  resolveFundRound,
  type SleeveState,
} from "./resolveFund.ts";

/** The AFS sleeve a bank member keeps when everything else sits in the HTM book. */
export const PLACEHOLDER_SLEEVE_USD = 1;

const BOND_KEYS: ReadonlyArray<["w2" | "w10" | "w30", BondTenor]> = [["w2", "2y"], ["w10", "10y"], ["w30", "30y"]];

export interface BankRoundInput extends FundRoundInput {
  bank: {
    /** The desk head's tag for this round's new bond purchases. */
    tag: "afs" | "htm";
    book: HtmBook;
    /** True in an episode tagged as a bank run. */
    runCertain: boolean;
    rng: Rng;
    /** Last round of the session: every HTM lot is marked to market. */
    finalRound: boolean;
  };
}

export interface BankRoundResult extends FundRoundResult {
  bank: {
    htmPurchases: Partial<Record<BondTenor, number>>;
    htmIncome: number;
    matured: number;
    /** Unrealized HTM P&L after pricing; shown to the bank's own players only. */
    unrealized: number;
    runProbability: number;
    run: DepositRunResult | null;
    finalMark: number;
    book: HtmLot[];
  };
}

/** Move cash into a sleeve, keeping its dollar positions unchanged. */
function addCash(s: SleeveState, amount: number): SleeveState {
  if (amount === 0) return s;
  const capital = s.capital + amount;
  const k = s.capital / capital;
  const w = s.weights;
  return { ...s, capital, weights: { w2: w.w2 * k, w10: w.w10 * k, w30: w.w30 * k, equityFutures: w.equityFutures * k, steepener: w.steepener * k } };
}

/**
 * Resolve a bank fund's round (spec: Engine spec, Bank treasury: deposit run).
 *
 * In an HTM round, each member's bond increases become HTM lots, funded from
 * that member's cash, and the member's AFS bonds stay where they were. The
 * AFS sleeves then resolve as a normal round. Auction awards land first and
 * are booked AFS; a bank that wants them in HTM cannot move them in v1. The book accrues, ages, and
 * repays matured lots; a deposit run is drawn from the hidden loss; and in
 * the final round the whole book is marked to market. The fund is scored on
 * book return: AFS at market, HTM at cost, plus realized gains and losses.
 *
 * Simplification in v1: a run takes cash and AFS bonds from every sleeve in
 * proportion to its size.
 */
export function resolveBankRound(input: BankRoundInput): BankRoundResult {
  const p = input.params ?? DEFAULT_PARAMS;
  const win: MarketWindow = input.window;
  const start = windowStart(win);
  const end = windowEnd(win);
  const { tag, rng } = input.bank;

  const bookStart = htmBookValue(input.bank.book);
  const sleevesStart = input.members.reduce((s, m) => s + m.sleeve.capital, 0);
  const totalStart = sleevesStart + bookStart;

  // 0. Auction awards land in the sleeves at the stop-out; their entry gain is
  // part of the round's return because totalStart is measured before them.
  const landed = input.members.map(({ sleeve, target, award }) =>
    award ? { sleeve: awardedSleeve(sleeve, award, start.curve["10y"]).sleeve, target } : { sleeve, target },
  );

  // 1. Route this round's bond increases into HTM lots when tagged.
  const purchases: Partial<Record<BondTenor, number>> = {};
  let purchaseCost = 0;
  const members = landed.map(({ sleeve, target }) => {
    // A member with no capital buys nothing; it must not be handed a placeholder dollar.
    if (tag === "afs" || !(sleeve.capital > 0)) return { sleeve, target };
    let bought = 0;
    const afsTarget: SleeveWeights = { ...target };
    for (const [key, tenor] of BOND_KEYS) {
      const buy = Math.max(0, target[key] - sleeve.weights[key]) * sleeve.capital;
      if (buy <= 0) continue;
      purchases[tenor] = (purchases[tenor] ?? 0) + buy;
      afsTarget[key] = Math.min(target[key], sleeve.weights[key]);
      bought += buy;
    }
    // A member who moves everything into HTM keeps a $1 placeholder sleeve so
    // the AFS round stays well defined; its effect on returns is negligible.
    const afsCapital = Math.max(PLACEHOLDER_SLEEVE_USD, sleeve.capital - bought);
    const k = sleeve.capital / afsCapital;
    const rescale = (w: SleeveWeights): SleeveWeights => ({
      w2: w.w2 * k, w10: w.w10 * k, w30: w.w30 * k, equityFutures: w.equityFutures * k, steepener: w.steepener * k,
    });
    return { sleeve: { ...sleeve, capital: afsCapital, weights: rescale(sleeve.weights) }, target: rescale(afsTarget) };
  });
  for (const [, tenor] of BOND_KEYS) {
    const face = purchases[tenor] ?? 0;
    purchaseCost += tradingCostUsd({
      notional: face,
      halfSpreadBp: p.halfSpreadBp[tenor === "2y" ? "w2" : tenor === "10y" ? "w10" : "w30"],
      stress: stressMultiplier(start.vix),
      liquidityUsd: p.liquidityUsd,
      etaBp: p.etaBp,
    });
  }
  const book0 = bookHtmPurchases(input.bank.book, purchases, start.curve);

  // 2. AFS sleeves resolve as a normal round.
  const afs = resolveFundRound({ ...input, members });

  // 3. The book accrues, ages, and repays matured lots.
  const income = htmIncome(book0, win.dtYears);
  const aged = ageHtmBook(book0, win.dtYears);
  const unrealized = htmUnrealized(aged.book, end.curve);
  const totalBeforeRun = afs.capitalEnd + htmBookValue(aged.book) + aged.matured + income - purchaseCost;

  // 4. Deposit run, drawn from the hidden loss.
  const runProbability = bankRunProbability(unrealized, totalBeforeRun, input.bank.runCertain);
  const runDraw = rng.next();
  let run: DepositRunResult | null = null;
  let book: HtmLot[] = aged.book;
  let realized = 0;
  let sleeveWithdrawal = 0;
  if (runDraw < runProbability) {
    const afsBonds = afs.members.reduce((s, m) => s + m.capitalEnd * (m.next.weights.w2 + m.next.weights.w10 + m.next.weights.w30), 0);
    const cashAvailable = afs.capitalEnd - afsBonds + aged.matured + income - purchaseCost;
    run = executeDepositRun({ capital: totalBeforeRun, cash: cashAvailable, afsValue: afsBonds, book: aged.book, curve: end.curve });
    book = run.book;
    realized = run.realizedHtm;
    sleeveWithdrawal = run.fromCash + run.fromAfs;
  }

  // 5. Final round: the market sees through the book.
  let finalMark = 0;
  if (input.bank.finalRound) {
    finalMark = finalHtmMark(book, end.curve);
  }

  // Return is measured before the withdrawal, which is a capital flow. Selling
  // HTM lots below cost makes the hidden loss real; the final mark does the
  // same for the whole book.
  const fundReturn = (totalBeforeRun + realized + finalMark) / totalStart - 1;
  const capitalEnd = totalBeforeRun + realized + finalMark - (run?.withdrawn ?? 0);

  // Redistribute fund-level cash (income, maturities, purchase costs) and the run to sleeves.
  const sleeveCash = aged.matured + income - purchaseCost;
  const weights = afs.members.map((m) => m.capitalEnd);
  const totalSleeves = weights.reduce((s, x) => s + x, 0);
  for (const [i, m] of afs.members.entries()) {
    const shareOf = totalSleeves > 0 ? weights[i]! / totalSleeves : 1 / afs.members.length;
    let next = addCash(m.next, sleeveCash * shareOf);
    if (sleeveWithdrawal > 0 && next.capital > 0) {
      // A run can draw a sleeve down to nothing; it keeps the $1 placeholder so the next round is defined.
      const keep = 1 - (sleeveWithdrawal * shareOf) / next.capital;
      next = { ...next, capital: Math.max(PLACEHOLDER_SLEEVE_USD, next.capital * Math.max(0, keep)) };
    }
    m.next = next;
  }

  const index = input.fund.index * (1 + fundReturn);
  const peak = Math.max(input.fund.peak, index);
  let next = { ...input.fund, index, peak };
  let blowUp = afs.blowUp;
  let penaltyPoints = afs.penaltyPoints - (afs.blowUp ? BLOW_UP_PENALTY : 0);
  if (isBlowUp(peak, index, 0, 1)) {
    blowUp = relaunch(input.fund.originalCapital);
    next = { ...input.fund, tier: blowUp.tier, originalCapital: blowUp.capital, index: 1, peak: 1 };
    for (const m of afs.members) {
      m.next = { memberId: m.memberId, capital: blowUp.capital / afs.members.length, weights: NO_POSITIONS, index: 1, peak: 1, activeIndex: 1, activePeak: 1, halfCapital: false };
    }
    book = [];
    penaltyPoints += BLOW_UP_PENALTY;
  } else {
    blowUp = null;
  }

  return {
    ...afs,
    fundReturn,
    normalizedExcess: normalizedExcess(fundReturn, afs.benchmarkReturn, MANDATES.bank.tau, win.dtYears),
    capitalStart: totalStart,
    capitalEnd,
    blowUp,
    penaltyPoints,
    next,
    bank: {
      htmPurchases: purchases,
      htmIncome: income,
      matured: aged.matured,
      unrealized,
      runProbability,
      run,
      finalMark,
      book,
    },
  };
}
