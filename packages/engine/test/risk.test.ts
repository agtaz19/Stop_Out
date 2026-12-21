import { describe, expect, it } from "vitest";
import {
  assessMarginCall,
  bankRunProbability,
  bufferUsd,
  drawdown,
  drawFundSize,
  hitsDrawdownStop,
  initialMarginUsd,
  isBlowUp,
  marginShortfallPenalty,
  pensionLiabilityReturn,
  relaunch,
  tierForAum,
  variationMarginUsd,
} from "../src/index.ts";

describe("margin", () => {
  it("matches the spec's pension without a buffer: forced sale, 35 points at VIX 35", () => {
    // 150% in 30s on $100M, 50% repo, 30y +60bp: loss = 16 x 0.6% x $150M.
    const M = variationMarginUsd(0, -16 * 0.006 * 150e6, 50e6, 150e6);
    expect(M).toBeCloseTo(4.8e6, 0);
    const call = assessMarginCall(M, 0, 35);
    expect(call.met).toBe(false);
    expect(call.shortfall).toBeCloseTo(4.8e6, 0);
    expect(call.penaltyPoints).toBeCloseTo(35, 10);
  });

  it("matches the spec's pension with a 2y buffer: call met, no penalty", () => {
    const M = variationMarginUsd(0, -13.54e6, 50e6, 150e6);
    // Only the unencumbered two-thirds of the 2y holding counts.
    const B = bufferUsd(-0.5 * 100e6, 0, 9.9e6, 50 / 150);
    expect(B).toBeCloseTo(6.6e6, 0);
    expect(assessMarginCall(M, B, 35)).toEqual({ met: true, shortfall: 0, penaltyPoints: 0 });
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
