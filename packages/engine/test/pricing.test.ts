import { describe, expect, it } from "vitest";
import {
  accruedInterest,
  cleanPrice,
  convexity,
  type Curve,
  modifiedDuration,
  parBondRoundReturn,
  shiftCurve,
  sleeveRoundReturn,
  steepenerLegDv01,
  stressMultiplier,
  tradingCostUsd,
  yieldAt,
} from "../src/index.ts";

const flat = (y: number): Curve => ({ "3m": y, "2y": y, "5y": y, "10y": y, "30y": y });
const noWeights = { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 };

describe("curve", () => {
  const c: Curve = { "3m": 0.05, "2y": 0.046, "5y": 0.043, "10y": 0.0425, "30y": 0.0441 };
  it("interpolates linearly between tenors and is flat beyond the ends", () => {
    expect(yieldAt(c, 7.5)).toBeCloseTo((0.043 + 0.0425) / 2, 12);
    expect(yieldAt(c, 0.1)).toBe(0.05);
    expect(yieldAt(c, 40)).toBe(0.0441);
  });
  it("shifts every tenor by the same amount", () => {
    const s = shiftCurve(c, 80);
    expect(s["10y"] - c["10y"]).toBeCloseTo(0.008, 12);
    expect(s["2y"] - s["10y"]).toBeCloseTo(c["2y"] - c["10y"], 12);
  });
});

describe("bond pricing", () => {
  it("prices a par bond at 100 on a coupon date", () => {
    expect(cleanPrice(0.0425, 10, 0.0425)).toBeCloseTo(100, 10);
  });
  it("accrues half a coupon period at 9.75 years remaining", () => {
    expect(accruedInterest(0.04, 9.75)).toBeCloseTo((100 * 0.04) / 2 / 2, 10);
  });
  it("earns exactly its coupon over half a year when yields do not move", () => {
    expect(parBondRoundReturn(10, 0.5, 0.0425, 0.0425)).toBeCloseTo(0.0425 * 0.5, 10);
  });
  it("matches the spec's 10y example: +30bp over 3 months is about -1.33%", () => {
    const y0 = 0.0425;
    const exact = parBondRoundReturn(10, 0.25, y0, y0 + 0.003);
    const d = modifiedDuration(y0, 10, y0);
    const cx = convexity(y0, 10, y0);
    const approx = y0 * 0.25 - d * 0.003 + 0.5 * cx * 0.003 ** 2;
    expect(d).toBeCloseTo(8.08, 1);
    expect(exact).toBeCloseTo(-0.0133, 3);
    expect(Math.abs(exact - approx)).toBeLessThan(0.0005);
  });
});

describe("sleeve round return", () => {
  const base = { capital: 100e6, dtYears: 0.25, equity: null, repoSpreadBp: 40, tradingCostUsd: 0 };
  it("returns the bill rate on an all-cash sleeve", () => {
    const r = sleeveRoundReturn({ ...base, weights: noWeights, start: flat(0.04), end: flat(0.05) });
    expect(r.total).toBeCloseTo(0.04 * 0.25, 12);
    expect(r.cashWeight).toBe(1);
  });
  it("charges repo at the bill rate plus the tier spread on negative cash", () => {
    const r = sleeveRoundReturn({ ...base, weights: { ...noWeights, w30: 1.5 }, start: flat(0.04), end: flat(0.04) });
    expect(r.cashWeight).toBeCloseTo(-0.5, 12);
    expect(r.components.repo).toBeCloseTo(-0.5 * 0.044 * 0.25, 12);
  });
  it("pays a steepener $5k per bp per leg at 10% weight on $100M", () => {
    expect(steepenerLegDv01(0.1, 100e6)).toBeCloseTo(5000, 6);
    const end = { ...flat(0.04), "10y": 0.041 };
    const r = sleeveRoundReturn({ ...base, repoSpreadBp: 0, weights: { ...noWeights, steepener: 0.1 }, start: flat(0.04), end });
    // Flat start at the repo rate: no carry, so P&L = $5k x 10bp = $50k.
    expect(r.components.steepener * 100e6).toBeCloseTo(50000, 0);
  });
  it("refuses equity futures without equity data", () => {
    expect(() =>
      sleeveRoundReturn({ ...base, weights: { ...noWeights, equityFutures: 0.2 }, start: flat(0.04), end: flat(0.04) }),
    ).toThrow();
  });
});

describe("trading costs", () => {
  it("matches the spec: $500M of 10s costs 6.5bp, $10M costs about 2.2bp", () => {
    expect(tradingCostUsd({ notional: 500e6, halfSpreadBp: 1.5, stress: 1 })).toBeCloseTo(325000, 0);
    expect(tradingCostUsd({ notional: 10e6, halfSpreadBp: 1.5, stress: 1 })).toBeCloseTo(2207.1, 1);
  });
  it("scales with the VIX and caps at 4x", () => {
    expect(stressMultiplier(10)).toBe(1);
    expect(stressMultiplier(32)).toBeCloseTo(1.6, 12);
    expect(stressMultiplier(82.7)).toBe(4);
  });
  it("triples for forced sales", () => {
    const normal = tradingCostUsd({ notional: 50e6, halfSpreadBp: 3, stress: 2 });
    expect(tradingCostUsd({ notional: 50e6, halfSpreadBp: 3, stress: 2, forcedMultiple: 3 })).toBeCloseTo(3 * normal, 6);
  });
});
