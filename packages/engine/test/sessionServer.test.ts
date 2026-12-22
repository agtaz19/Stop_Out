import { describe, expect, it } from "vitest";
import {
  auctionMarketState,
  DEFAULT_SESSION_PARAMS,
  deskHeadFor,
  drawRoster,
  episodeAgentPanel,
  type EpisodeFile,
  type MarketWindow,
  parseMarketCsv,
  quotas,
  type SleeveState,
  validateCapitalMoves,
} from "../src/index.ts";

const entries = (sizes: number[]) => sizes.map((n, i) => ({ entryId: `e${i}`, memberIds: Array.from({ length: n }, (_, j) => `p${i}-${j}`) }));

describe("roster draw", () => {
  it("deals whole-number quotas by largest remainder", () => {
    expect(quotas({ small: 0.4, mid: 0.4, large: 0.2 }, ["small", "mid", "large"], 10)).toEqual({ small: 4, mid: 4, large: 2 });
    const q = quotas({ small: 0.4, mid: 0.4, large: 0.2 }, ["small", "mid", "large"], 7);
    expect(q.small + q.mid + q.large).toBe(7);
  });

  it("meets the tier quotas exactly, draws capital inside each band, and is reproducible from the seed", () => {
    const e = entries(Array.from({ length: 20 }, (_, i) => 1 + (i % 3)));
    const a = drawRoster(e, DEFAULT_SESSION_PARAMS, "s1");
    const b = drawRoster(e, DEFAULT_SESSION_PARAMS, "s1");
    expect(a).toEqual(b);
    const visible = a.filter((f) => f.visible);
    expect(visible.filter((f) => f.tier === "small").length).toBe(8);
    expect(visible.filter((f) => f.tier === "mid").length).toBe(8);
    expect(visible.filter((f) => f.tier === "large").length).toBe(4);
    for (const f of visible) {
      const [lo, hi] = DEFAULT_SESSION_PARAMS.tierBandsUsd[f.tier];
      expect(f.capital).toBeGreaterThanOrEqual(lo);
      expect(f.capital).toBeLessThanOrEqual(hi);
      expect([...f.deskOrder].sort()).toEqual([...f.memberIds].sort());
    }
    expect(drawRoster(e, DEFAULT_SESSION_PARAMS, "s2")).not.toEqual(a);
  });

  it("honors overrides inside the quotas and adds hidden house funds to a small room", () => {
    const e = entries([1, 1, 1, 1, 1]);
    const d = drawRoster(e, DEFAULT_SESSION_PARAMS, "s1", { e0: { role: "balanced", tier: "large" } });
    expect(d[0]!.role).toBe("balanced");
    expect(d[0]!.tier).toBe("large");
    const house = d.filter((f) => !f.visible);
    expect(house.length).toBe(3);
    expect(house.every((f) => f.entryId === null && f.house !== null)).toBe(true);
  });

  it("rotates the desk head and skips an absent member", () => {
    const order = ["a", "b", "c"];
    expect([1, 2, 3, 4].map((r) => deskHeadFor(order, r, () => true))).toEqual(["a", "b", "c", "a"]);
    expect(deskHeadFor(order, 2, (id) => id !== "b")).toBe("c");
    expect(deskHeadFor(order, 2, () => false)).toBe("b");
  });
});

describe("desk head capital moves", () => {
  const s = (id: string, capital: number): SleeveState => ({ memberId: id, capital, weights: { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 }, index: 1, peak: 1, activeIndex: 1, activePeak: 1, halfCapital: false });
  const sleeves = { a: s("a", 60e6), b: s("b", 40e6) };

  it("accepts moves within 20% of fund capital across the round", () => {
    expect(validateCapitalMoves(sleeves, 0, [{ from: "a", to: "b", amount: 20e6 }]).ok).toBe(true);
    expect(validateCapitalMoves(sleeves, 15e6, [{ from: "a", to: "b", amount: 10e6 }]).ok).toBe(false);
  });

  it("rejects moves outside the fund, to oneself, or beyond a sleeve", () => {
    expect(validateCapitalMoves(sleeves, 0, [{ from: "a", to: "z", amount: 1e6 }]).ok).toBe(false);
    expect(validateCapitalMoves(sleeves, 0, [{ from: "a", to: "a", amount: 1e6 }]).ok).toBe(false);
    expect(validateCapitalMoves({ a: s("a", 5e6), b: s("b", 95e6) }, 0, [{ from: "a", to: "b", amount: 6e6 }]).ok).toBe(false);
    expect(validateCapitalMoves(sleeves, 0, [{ from: "a", to: "b", amount: -1 }]).ok).toBe(false);
  });
});

describe("uploaded market paths", () => {
  it("parses FRED headers and percent yields into rows", () => {
    const csv = "DATE,DGS3MO,DGS2,DGS5,DGS10,DGS30,VIXCLS,SP500\n2024-01-02,5.40,4.33,3.93,3.95,4.10,13.2,4742.8\n2024-01-03,5.39,4.33,3.90,3.91,4.05,14.0,4704.8\n";
    const r = parseMarketCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.rows.length).toBe(2);
    expect(r.rows[0]!.curvePct["10y"]).toBe(3.95);
    expect(r.rows[0]!.equity).toBe(4742.8);
    expect(r.rows[1]!.vix).toBe(14);
  });

  it("reports every problem with its line number", () => {
    const csv = "date,3m,2y,5y,10y,30y,vix\n2024-01-02,5.4,4.3,3.9,abc,4.1,13\n2024-01-01,5.4,4.3,3.9,3.9,4.1,13\n2024-01-03,5.4,4.3,3.9,3.9,4.1,\n";
    const r = parseMarketCsv(csv);
    expect(r.errors.length).toBeGreaterThanOrEqual(2);
    expect(r.errors.some((e) => e.includes("line 2"))).toBe(true);
    expect(parseMarketCsv("date,2y,10y\n2024-01-02,4,4\n2024-01-03,4,4\n").errors.some((e) => e.includes("missing column"))).toBe(true);
  });
});

describe("auction agents' market state", () => {
  const curve = { "3m": 0.05, "2y": 0.045, "5y": 0.042, "10y": 0.041, "30y": 0.043 };
  const w = { id: "w", dtYears: 0.1, equityDividends: 0, days: [{ date: "2024-01-02", curve, vix: 18 }, { date: "2024-01-03", curve, vix: 18 }] } as unknown as MarketWindow;

  it("reads slope and VIX at the open and the analyst panel's level against its average", () => {
    const ep = { derived: { analyst_panel: { dgs10: { vs_1y_avg_bp: 35 } } } } as unknown as EpisodeFile;
    const st = auctionMarketState(w, { lastTenYearChangeBp: 12, tags: ["supply"], panel: episodeAgentPanel(ep) });
    expect(st.slope2s10sBp).toBeCloseTo(-40, 6);
    expect(st.vix).toBe(18);
    expect(st.tenYearVsAverageBp).toBe(35);
    expect(st.tenYearChangeBp).toBe(12);
    expect(st.tags).toEqual(["supply"]);
  });

  it("treats a missing panel as neutral", () => {
    const st = auctionMarketState(w, { lastTenYearChangeBp: 0 });
    expect(st.tenYearVsAverageBp).toBe(0);
    expect(st.dollarChangePct).toBe(0);
  });
});
