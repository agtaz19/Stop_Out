import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { benchmarkWeights, REGIMES, whenIssuedFor } from "@stop-out/engine";
import { describe, expect, it } from "vitest";
import { workedExamples } from "../src/examples.ts";
import { runSandbox } from "../src/sandbox.ts";
import { practiceWindow } from "../src/windows.ts";

const ex = Object.fromEntries(workedExamples().map((e) => [e.id, e]));
const rows = (id: string, t = 0) => ex[id]!.tables[t]!.rows;

describe("worked examples", () => {
  it("has the seven examples of the spec, each with a question, a table, steps, and a takeaway", () => {
    expect(Object.keys(ex)).toEqual(["bond", "auction", "margin", "bank", "pension", "scoring", "penalties"]);
    for (const e of Object.values(ex)) {
      expect(e.question.endsWith("?") || e.question.endsWith(".")).toBe(true);
      expect(e.tables.length).toBeGreaterThan(0);
      expect(e.steps.length).toBeGreaterThan(2);
      expect(e.takeaway.length).toBeGreaterThan(40);
      expect(JSON.stringify(e)).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it("clears the auction at the bid where demand runs out and prorates it", () => {
    const result = rows("auction", 1)[0]!;
    expect(result.slice(0, 2)).toEqual(["4.255%", "+0.5bp"]);
    expect(rows("auction").find((r) => r[0] === "Your fund")![4]).toBe("$39.2M");
    expect(rows("auction").find((r) => r[0] === "Dealer E")![4]).toBe("$0");
  });

  it("shows one call missed and one met for each kind of book", () => {
    for (const t of [0, 1]) {
      const [thin, sized] = rows("margin", t);
      expect(thin![4]).toMatch(/^short/);
      expect(thin![5]).toBe("−42");
      expect(sized![4]).toBe("met");
    }
    const [solo, team] = rows("penalties", 1);
    expect(solo![3]).toMatch(/^short/);
    expect(team![3]).toBe("met");
  });

  it("trips the drawdown stop from the peak, not the start", () => {
    const path = rows("penalties", 2);
    expect(path.at(-1)![4]).toMatch(/^yes/);
    expect(path.slice(0, -1).every((r) => r[4] === "no")).toBe(true);
  });

  it("hides the bank's selloff in HTM until the run makes part of it real", () => {
    const t = rows("bank");
    const get = (label: string) => t.find((r) => r[0] === label)!;
    expect(get("Reported return")[1]).toMatch(/^−/);
    expect(get("Reported return")[2]).toMatch(/^\+/);
    expect(get("HTM loss made real")[1]).toBe("$0");
    expect(get("HTM loss made real")[2]).toMatch(/^−\$/);
  });

  it("ranks the honest forecast range first", () => {
    const f = rows("scoring", 1);
    const scores = f.map((r) => Number(r[4]));
    expect(scores.indexOf(Math.min(...scores))).toBe(1);
  });
});

describe("sandbox", () => {
  it("is deterministic and ranks against the same field of 40", () => {
    const input = { role: "macro" as const, tier: "mid" as const, regime: "selloff" as const, weights: { ...benchmarkWeights("macro"), w10: 2, w2: 0.3 } };
    const a = runSandbox(input);
    const b = runSandbox(input);
    expect(a).toEqual(b);
    expect(a.field).toBe(41);
    expect(a.round!.rank).toBeGreaterThanOrEqual(1);
    expect(a.round!.roundPoints).toBeCloseTo(a.round!.perRound * a.round!.percentile, 12);
  });

  it("refuses a book the phone would refuse, and resolves every role's benchmark on every window", () => {
    expect(runSandbox({ role: "pension", tier: "mid", regime: "calm", weights: { ...benchmarkWeights("pension"), w30: 2 } }).round).toBeNull();
    for (const regime of REGIMES)
      for (const role of ["macro", "bank", "pension", "balanced"] as const) {
        const r = runSandbox({ role, tier: "small", regime, weights: benchmarkWeights(role) });
        expect(r.check.ok).toBe(true);
        // The benchmark book trails its benchmark only by trading costs. A pension's
        // benchmark is its liabilities, which 30y bonds hedge only approximately.
        expect(Math.abs(r.round!.activeReturn)).toBeLessThan(role === "pension" ? 0.03 : 0.002);
      }
  });

  it("adds an auction award to the 10y and scores a forecast", () => {
    const wi = whenIssuedFor(practiceWindow("rally").window);
    const r = runSandbox({ role: "macro", tier: "mid", regime: "rally", weights: benchmarkWeights("macro"), auction: { mode: "competitive", bids: [{ yield: wi - 0.002, size: 20e6 }] }, forecast: { lower: wi - 0.005, upper: wi + 0.005 } });
    expect(r.auction!.award).toBeGreaterThan(0);
    // The award enters at market value: face plus the entry gain, on capital that includes the gain.
    expect(r.held.w10).toBeCloseTo((r.auction!.award + r.auction!.entryGainUsd) / (r.capital + r.auction!.entryGainUsd), 9);
    expect(r.forecast!.points).toBeGreaterThanOrEqual(0);
    expect(r.forecast!.points).toBeLessThanOrEqual(25);
  });
});

describe("single-file build", () => {
  const file = join(import.meta.dirname, "..", "dist", "Stop_Out-Desk_Prep_Kit.html");
  it.skipIf(!existsSync(file))("references nothing outside the file", () => {
    const html = readFileSync(file, "utf8");
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+stylesheet/);
    expect(html).not.toMatch(/url\(["']?(https?:|\.?\/)/);
    expect(html).not.toMatch(/https?:\/\/fonts\./);
  });
});
