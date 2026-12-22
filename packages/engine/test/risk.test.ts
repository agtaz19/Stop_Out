import { describe, expect, it } from "vitest";
import {
  assessMarginCall,
  bankRunProbability,
  bufferCapacityBp,
  collateralLayout,
  haircutsPosted,
  marginBuffer,
  marginCallAt,
  drawdown,
  stressMultiplier,
  drawFundSize,
  hitsDrawdownStop,
  initialMarginUsd,
  isBlowUp,
  marginShortfallPenalty,
  pensionLiabilityReturn,
  relaunch,
  tierForAum,
} from "../src/index.ts";

describe("margin", () => {
  it("finances longs beyond capital in repo, longest maturity first", () => {
    const l = collateralLayout({ w2: 20e6, w10: 30e6, w30: 100e6 }, { w2: 0, w10: 0, w30: 0 }, 100e6);
    expect(l.repo).toEqual({ w2: 0, w10: 0, w30: 50e6 });
    expect(l.outright).toEqual({ w2: 20e6, w10: 30e6, w30: 50e6 });
    expect(l.freeCash).toBe(0);
    // 2y at 99% of value, less 4% on the financed 30s.
    expect(marginBuffer(l, 0, 1)).toBeCloseTo(0.99 * 20e6 - 0.04 * 50e6, 0);
    // At VIX 80 haircuts are four times as large.
    expect(marginBuffer(l, 0, stressMultiplier(80))).toBeCloseTo(0.96 * 20e6 - 0.16 * 50e6, 0);
  });

  it("posts haircuts on shorts and keeps short-sale proceeds out of the buffer", () => {
    const l = collateralLayout({ w2: 0, w10: 0, w30: 0 }, { w2: 0, w10: 200e6, w30: 0 }, 100e6);
    expect(l.freeCash).toBe(100e6);
    expect(haircutsPosted(l, 1)).toBeCloseTo(4e6, 0);
    expect(marginBuffer(l, 1e6, 1)).toBeCloseTo(95e6, 0);
  });

  it("calls losses on the financed and short book, rising haircuts, and a fall in 2y collateral", () => {
    const l = collateralLayout({ w2: 20e6, w10: 0, w30: 100e6 }, { w2: 0, w10: 10e6, w30: 0 }, 100e6);
    const pnl = { long: { w2: -0.2e6, w10: 0, w30: -6e6 }, short: { w2: 0, w10: -0.5e6, w30: 0 } };
    // Financed: 20/100 of the 30y loss and all the short loss; the 2y buffer loses 0.2M plus the haircut change.
    const M = marginCallAt(l, -1e6, pnl, 1, 1);
    expect(M).toBeCloseTo(1e6 + 0.2 * 6e6 + 0.5e6 + 0.99 * 0.2e6, 0);
    const stressed = marginCallAt(l, 0, { long: { w2: 0, w10: 0, w30: 0 }, short: { w2: 0, w10: 0, w30: 0 } }, 1, 2);
    expect(stressed).toBeCloseTo(0.04 * 20e6 + 0.02 * 10e6 + 0.01 * 20e6, 0);
  });

  it("reports how far yields can rise before a call", () => {
    const l = collateralLayout({ w2: 10e6, w10: 0, w30: 140e6 }, { w2: 0, w10: 0, w30: 0 }, 100e6);
    const bp = bufferCapacityBp(l, 7.9e6, { w2: 1.9e-4, w10: 8.2e-4, w30: 1.7e-3 });
    expect(bp).toBeCloseTo(7.9e6 / (1.7e-3 * 50e6 + 1.9e-4 * 10e6), 6);
    expect(bufferCapacityBp(collateralLayout({ w2: 0, w10: 0, w30: 100e6 }, { w2: 0, w10: 0, w30: 0 }, 100e6), 0, { w2: 1, w10: 1, w30: 1 })).toBe(
      Number.POSITIVE_INFINITY,
    );
  });

  it("calls the shortfall beyond the buffer", () => {
    expect(assessMarginCall(12e6, 4e6, 35)).toEqual({ met: false, shortfall: 8e6, penaltyPoints: 35 });
    expect(assessMarginCall(3e6, 4e6, 35)).toEqual({ met: true, shortfall: 0, penaltyPoints: 0 });
  });

  it("scales the shortfall penalty from 20 to 60 points with the window's peak VIX", () => {
    expect(marginShortfallPenalty(15)).toBe(20);
    expect(marginShortfallPenalty(40)).toBe(40);
    expect(marginShortfallPenalty(82)).toBe(60);
  });

  it("takes 8% of futures and 2% of each steepener leg as initial margin", () => {
    expect(initialMarginUsd(-10e6, [26e6, 6e6])).toBeCloseTo(0.8e6 + 0.64e6, 6);
  });
});

describe("drawdown stop, blow-up, and relaunch", () => {
  it("stops a share at 10% below its peak", () => {
    expect(hitsDrawdownStop(1.2, 1.08)).toBe(true);
    expect(hitsDrawdownStop(1.2, 1.081)).toBe(false);
    expect(drawdown(1, 1.1)).toBe(0);
  });
  it("blows up a fund at 35% below peak or on a shortfall beyond liquidation value", () => {
    expect(isBlowUp(1, 0.65, 0, 1)).toBe(true);
    expect(isBlowUp(1, 0.7, 0, 1)).toBe(false);
    expect(isBlowUp(1, 0.9, 5e6, 4e6)).toBe(true);
  });
  it("relaunches at 25% of starting capital and re-tiers", () => {
    expect(relaunch(500e6)).toEqual({ capital: 125e6, tier: "mid" });
    expect(relaunch(10e6)).toEqual({ capital: 2.5e6, tier: "small" });
    expect(relaunch(1e9).tier).toBe("large");
  });
  it("draws fund sizes inside each tier band, rounded to $1M", () => {
    for (const u of [0, 0.37, 0.999]) {
      const s = drawFundSize("mid", u);
      expect(s).toBeGreaterThanOrEqual(50e6);
      expect(s).toBeLessThanOrEqual(150e6);
      expect(s % 1e6).toBe(0);
    }
    expect(tierForAum(200e6)).toBe("mid");
  });
});

describe("role events", () => {
  it("gives the spec's run probabilities", () => {
    expect(bankRunProbability(0, 100e6)).toBeCloseTo(0.05, 12);
    expect(bankRunProbability(-10e6, 100e6)).toBeCloseTo(0.25, 12);
    expect(bankRunProbability(-40e6, 100e6)).toBe(0.5);
    expect(bankRunProbability(0, 100e6, true)).toBe(1);
  });
  it("matches the results mockup: 30y +34bp over 3 months is about -4.14% on liabilities", () => {
    expect(pensionLiabilityReturn(0.0441, 0.0034, 0.25)).toBeCloseTo(-0.0414, 4);
  });
});
