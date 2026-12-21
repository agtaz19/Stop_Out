import { describe, expect, it } from "vitest";
import {
  clearAuction,
  compareForAwards,
  createRng,
  drawCurveOffsetBp,
  normalizedExcess,
  scaledTau,
  type AwardStanding,
  type CompetitiveBid,
} from "../src/index.ts";

describe("seeded randomness", () => {
  it("replays the same sequence from the same seed", () => {
    const a = createRng("session-1"), b = createRng("session-1"), c = createRng("session-2");
    const seq = (r: typeof a) => Array.from({ length: 5 }, () => r.next());
    expect(seq(a)).toEqual(seq(b));
    expect(seq(createRng("session-1"))).not.toEqual(seq(c));
  });
  it("draws standard normals", () => {
    const r = createRng("normal-check");
    const xs = Array.from({ length: 20000 }, () => r.normal());
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1));
    expect(Math.abs(mean)).toBeLessThan(0.03);
    expect(Math.abs(sd - 1)).toBeLessThan(0.03);
  });
});

describe("curve offset", () => {
  it("stays within 50 to 150bp in either direction", () => {
    const r = createRng("offsets");
    const draws = Array.from({ length: 5000 }, () => drawCurveOffsetBp(r, 500));
    for (const o of draws) expect(Math.abs(o) >= 50 && Math.abs(o) <= 150).toBe(true);
    const negShare = draws.filter((o) => o < 0).length / draws.length;
    expect(negShare).toBeGreaterThan(0.45);
    expect(negShare).toBeLessThan(0.55);
  });
  it("never pushes a near-zero bill below 5bp", () => {
    const r = createRng("zero-rates");
    for (let i = 0; i < 2000; i += 1) expect(2 + drawCurveOffsetBp(r, 2)).toBeGreaterThanOrEqual(5);
  });
  it("is replayable from its seed", () => {
    expect(drawCurveOffsetBp(createRng("ep-7"), 300)).toBe(drawCurveOffsetBp(createRng("ep-7"), 300));
  });
});

describe("auction clearing", () => {
  const M = 1e6;
  const table: CompetitiveBid[] = [
    { bidder: "foreign-official", bidderClass: "indirect", yield: 0.04245, size: 300 * M },
    { bidder: "large-fund", bidderClass: "dealer", yield: 0.04248, size: 200 * M },
    { bidder: "real-money", bidderClass: "direct", yield: 0.0425, size: 250 * M },
    { bidder: "small-fund", bidderClass: "indirect", yield: 0.04252, size: 15 * M },
    { bidder: "hedge-funds", bidderClass: "direct", yield: 0.04253, size: 150 * M },
    { bidder: "mid-fund", bidderClass: "direct", yield: 0.04255, size: 100 * M },
    { bidder: "house-dealer", bidderClass: "dealer", yield: 0.04265, size: 1200 * M },
  ];
  const nc = [10, 10, 5, 5].map((s, i) => ({ bidder: `nc-${i}`, size: s * M }));

  it("reproduces the worked example from the spec walkthrough", () => {
    const r = clearAuction({ offering: 1000 * M, whenIssued: 0.0425, competitive: table, nonCompetitive: nc });
    expect(r.stopOut).toBeCloseTo(0.04255, 12);
    expect(r.tailBp).toBeCloseTo(0.5, 9);
    expect(r.allottedAtHigh).toBeCloseTo(0.55, 12);
    expect(r.awards["mid-fund"]).toBeCloseTo(55 * M, 0);
    expect(r.awards["house-dealer"]).toBeUndefined();
    expect(r.bidToCover).toBeCloseTo(2.245, 9);
    expect(r.shares.dealer).toBeCloseTo(0.2, 9);
    expect(r.shares.direct).toBeCloseTo(0.455, 9);
    expect(r.shares.indirect).toBeCloseTo(0.315, 9);
    expect(r.shares.nonCompetitive).toBeCloseTo(0.03, 9);
    expect(r.unsold).toBeCloseTo(0, 6);
  });

  it("caps any bidder at 35% of the offering", () => {
    const r = clearAuction({
      offering: 1000 * M,
      whenIssued: 0.04,
      competitive: [
        { bidder: "whale", bidderClass: "dealer", yield: 0.039, size: 600 * M },
        { bidder: "rest-a", bidderClass: "direct", yield: 0.0401, size: 2000 * M },
        { bidder: "rest-b", bidderClass: "direct", yield: 0.0401, size: 2000 * M },
      ],
      nonCompetitive: [],
    });
    expect(r.awards["whale"]).toBeCloseTo(350 * M, 0);
    // The cap binds every bidder, so the remaining 650M splits evenly at the stop-out.
    expect(r.awards["rest-a"]).toBeCloseTo(325 * M, 0);
    expect(r.awards["rest-b"]).toBeCloseTo(325 * M, 0);
    expect(r.unsold).toBeCloseTo(0, 6);
  });

  it("cannot be backstopped by one bidder, because the cap binds it too", () => {
    const r = clearAuction({
      offering: 1000 * M,
      whenIssued: 0.04,
      competitive: [{ bidder: "lone-dealer", bidderClass: "dealer", yield: 0.041, size: 5000 * M }],
      nonCompetitive: [],
    });
    expect(r.awards["lone-dealer"]).toBeCloseTo(350 * M, 0);
    expect(r.unsold).toBeCloseTo(650 * M, 0);
  });

  it("limits non-competitive bids to $10M and fills them first", () => {
    const r = clearAuction({
      offering: 500 * M,
      whenIssued: 0.04,
      competitive: ["d1", "d2", "d3"].map((b) => ({ bidder: b, bidderClass: "dealer" as const, yield: 0.041, size: 1000 * M })),
      nonCompetitive: [{ bidder: "small", size: 15 * M }],
    });
    expect(r.awards["small"]).toBeCloseTo(10 * M, 0);
    // 490M left for three dealers bidding at one level.
    expect(r.awards["d1"]).toBeCloseTo(490 * M / 3, 0);
    expect(r.unsold).toBeCloseTo(0, 6);
  });

  it("reports unsold supply when the auction is undersubscribed", () => {
    const r = clearAuction({
      offering: 1000 * M,
      whenIssued: 0.04,
      competitive: [{ bidder: "a", bidderClass: "direct", yield: 0.041, size: 300 * M }],
      nonCompetitive: [],
    });
    expect(r.unsold).toBeCloseTo(700 * M, 0);
    expect(r.stopOut).toBe(0.041);
  });
});

describe("fund score pieces", () => {
  it("scales the risk budget with the square root of window length", () => {
    expect(scaledTau(0.06, 0.25)).toBeCloseTo(0.06, 12);
    expect(scaledTau(0.06, 1)).toBeCloseTo(0.12, 12);
    expect(normalizedExcess(0.03, 0.01, 0.06, 1)).toBeCloseTo(0.02 / 0.12, 12);
  });

  it("breaks award ties by penalties first, then the seeded draw last", () => {
    const base: AwardStanding = {
      total: 600, riskAdjusted: 200, forecast: 100, maxDrawdown: 0.08, draw: 0.5,
      penalties: { blowUps: 0, marginShortfalls: 0, marginShortfallPoints: 0, drawdownStops: 0 },
    };
    const penalized = { ...base, penalties: { ...base.penalties, drawdownStops: 1 } };
    expect(compareForAwards(base, penalized)).toBeLessThan(0);
    const luckier = { ...base, draw: 0.1 };
    expect(compareForAwards(luckier, base)).toBeLessThan(0);
    const higher = { ...penalized, total: 601 };
    expect(compareForAwards(higher, base)).toBeLessThan(0);
  });
});
