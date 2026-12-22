import { createRng, type MarketWindow, peakVix, type Regime, REGIMES, regimeSpec, syntheticWindow, windowEnd, windowStart } from "@stop-out/engine";

/**
 * Practice windows for the prep kit. The spec reserves five real episodes
 * for practice (Jun to Dec 2004, Aug 2011, Nov 2016, Q4 2018, Q1 2021); they
 * arrive with the data pipeline in phase 8. Until then each practice window
 * is a fixed fictional draw of one market regime, so every player sees the
 * same numbers and none of them hints at a game round.
 */
export interface PracticeWindow {
  regime: Regime;
  label: string;
  /** What kind of market it is, told up front: practice is not a guessing game. */
  note: string;
  window: MarketWindow;
}

const NOTES: Readonly<Record<Regime, string>> = {
  calm: "A quiet market: small moves in yields, low volatility.",
  selloff: "Yields rise across the curve and volatility picks up.",
  rally: "Yields fall as growth worries build.",
  stress: "A flight to safety: stocks fall hard, volatility spikes, and short yields drop.",
  "inflation-scare": "Inflation surprises push short yields up faster than long ones.",
  whipsaw: "Yields swing one way, then the other, before the window ends.",
};

const LABELS: Readonly<Record<Regime, string>> = {
  calm: "Practice A · calm",
  selloff: "Practice B · selloff",
  rally: "Practice C · rally",
  stress: "Practice D · stress",
  "inflation-scare": "Practice E · inflation scare",
  whipsaw: "Practice F · whipsaw",
};

const cache = new Map<Regime, PracticeWindow>();

export function practiceWindow(regime: Regime): PracticeWindow {
  const hit = cache.get(regime);
  if (hit) return hit;
  const seed = `prep-kit:${regime}`;
  const window = syntheticWindow(`practice-${regime}`, regimeSpec(regime, createRng(seed), seed));
  const out = { regime, label: LABELS[regime], note: NOTES[regime], window };
  cache.set(regime, out);
  return out;
}

export const PRACTICE: readonly Regime[] = REGIMES;

/** Opening facts a player sees before trading: the start curve, VIX, and length. */
export function windowFacts(w: MarketWindow) {
  const s = windowStart(w);
  const e = windowEnd(w);
  return {
    days: w.days.length - 1,
    dtYears: w.dtYears,
    start: s.curve,
    end: e.curve,
    vixStart: s.vix,
    vixPeak: peakVix(w),
    equityChange: s.equity !== null && e.equity !== null ? e.equity / s.equity - 1 : null,
  };
}
