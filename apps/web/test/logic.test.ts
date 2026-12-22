import { checkAllocation, createRng, regimeSpec, stressMultiplier, syntheticWindow, windowStart } from "@stop-out/engine";
import { describe, expect, it } from "vitest";
import { parseBriefing } from "../src/lib/BriefingText.tsx";
import { bp, clock, pct, usd, usdM } from "../src/lib/format.ts";
import { holdsText, pooledMargin, REPO_HAIRCUT } from "../src/lib/risk.ts";
import { movesFromDeltas } from "../src/player/Huddle.tsx";

describe("formats", () => {
  it("prints money, percents, basis points, and timers as the mockups do", () => {
    expect(usd(16.8e6)).toBe("$16.8M");
    expect(usd(-877_000)).toBe("\u2212$877k");
    expect(usd(2140)).toBe("$2,140");
    expect(usd(10_000, { plus: true })).toBe("+$10k");
    expect(usdM(2_245e6)).toBe("$2,245M");
    expect(pct(-0.0522, 2)).toBe("\u22125.22%");
    expect(bp(31)).toBe("+31bp");
    expect(bp(-0.04, 0)).toBe("0bp");
    expect(clock(102_000)).toBe("01:42");
    expect(clock(-5)).toBe("00:00");
  });
});

describe("capital moves", () => {
  it("turns net changes into moves that net to zero", () => {
    const moves = movesFromDeltas({ A: -1.5e6, B: 1e6, C: 0.5e6, D: 0 });
    expect(moves).toEqual([
      { from: "A", to: "B", amount: 1e6 },
      { from: "A", to: "C", amount: 0.5e6 },
    ]);
    expect(movesFromDeltas({ A: 0 })).toEqual([]);
  });
});

describe("briefing text", () => {
  it("reads kicker, title, a table, and paragraphs, and never markup", () => {
    const b = parseBriefing("## KICKER\n# Title\n| a | **b** |\n|---|---|\n| x | 1 |\nPlain <b>text</b>");
    expect(b.map((x) => x.kind)).toEqual(["kicker", "title", "table", "p"]);
    expect(b[2]).toEqual({ kind: "table", rows: [["a", "**b**"], ["x", "1"]] });
    expect(b[3]).toEqual({ kind: "p", text: "Plain <b>text</b>" });
  });
});

describe("phone margin check", () => {
  const w = syntheticWindow("t", regimeSpec("stress", createRng("t"), "t"));
  const start = windowStart(w);
  const stress = stressMultiplier(start.vix);
  const costs = { halfSpreadBp: {}, liquidityUsd: 2e9, etaBp: 10, repoHaircut: { ...REPO_HAIRCUT } };

  it("agrees with the server's per-member check on when a share cannot post margin", () => {
    for (const weights of [
      { w2: 0, w10: 0.8, w30: 0.4, equityFutures: 0, steepener: 0 },
      { w2: 0.2, w10: 0.45, w30: 0.15, equityFutures: 0.1, steepener: 0 },
      { w2: 0, w10: 1.0, w30: 0.5, equityFutures: 0.5, steepener: 0 },
    ]) {
      const server = checkAllocation("pension", weights, 40e6, start.curve, stress);
      const phone = pooledMargin([{ capital: 40e6, weights }], start.curve, stress, costs);
      expect(phone.buffer).toBeCloseTo(server.marginBuffer, 2);
    }
  });

  it("pools members' collateral, so the fund can cover a member who cannot", () => {
    const short = { w2: 0, w10: 1.0, w30: 0.5, equityFutures: 0, steepener: 0 };
    const cash = { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 };
    const one = pooledMargin([{ capital: 40e6, weights: short }], start.curve, stress, costs);
    const both = pooledMargin([{ capital: 40e6, weights: short }, { capital: 40e6, weights: cash }], start.curve, stress, costs);
    expect(one.buffer).toBeLessThan(0);
    expect(both.buffer).toBeGreaterThan(0);
  });

  it("caps the capacity text", () => {
    expect(holdsText(93_105)).toBe("more than +300bp");
    expect(holdsText(Number.POSITIVE_INFINITY)).toBe("any rise");
    expect(holdsText(42.7)).toBe("+42bp");
  });
});
