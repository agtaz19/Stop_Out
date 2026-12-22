import { describe, expect, it } from "vitest";
import {
  assessMarginCall,
  bankRunProbability,
  bufferUsd,
  drawdown,
  haircutRate,
  REPO_HAIRCUT,
  stressMultiplier,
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
  it("calls futures losses, bond losses long or short, and rising haircuts", () => {
    expect(variationMarginUsd(0, -10e6, 2e6)).toBe(12e6);
    expect(variationMarginUsd(5e6, 3e6, 0)).toBe(0);
    expect(variationMarginUsd(-1e6, 2e6, -1e6)).toBe(1e6);
  });

  it("buffers with capital less haircuts and initial margin, and raises haircuts with VIX", () => {
    expect(bufferUsd(100e6, 6e6, 2e6)).toBe(92e6);
    expect(bufferUsd(10e6, 8e6, 4e6)).toBe(0);
    expect(haircutRate(REPO_HAIRCUT.w30, stressMultiplier(80))).toBeCloseTo(0.16, 12);
    expect(haircutRate(REPO_HAIRCUT.w10, stressMultiplier(15))).toBeCloseTo(0.02, 12);
    const call = assessMarginCall(12e6, 4e6, 35);
    expect(call).toEqual({ met: false, shortfall: 8e6, penaltyPoints: 35 });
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
