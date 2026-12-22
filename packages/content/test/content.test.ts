import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { activeDrawdownLimit } from "@stop-out/engine";
import { describe, expect, it } from "vitest";
import { ATTESTATION, CARDS, GLOSSARY, parseBriefing, parseRuns, redline, rulesSheet } from "../src/index.ts";

/** Rebuild one side of a redline: keep plain runs and one mark, drop the other. */
const side = (text: string, keep: "ins" | "del"): string =>
  text
    .split("\n\n")
    .map((p) => parseRuns(p).filter((r) => !r.mark || r.mark === keep).map((r) => r.text).join("").split(/\s+/).filter(Boolean).join(" "))
    .join("\n\n");
const norm = (t: string) => t.trim().split(/\r?\n\s*\r?\n/).map((p) => p.split(/\s+/).filter(Boolean).join(" ")).join("\n\n");

describe("briefing markup", () => {
  it("reads kicker, title, a table, and paragraphs, and never markup", () => {
    const b = parseBriefing("## KICKER\n# Title\n| a | **b** |\n|---|---|\n| x | 1 |\nPlain <b>text</b>");
    expect(b.map((x) => x.kind)).toEqual(["kicker", "title", "table", "p"]);
    expect(b[2]).toEqual({ kind: "table", rows: [["a", "**b**"], ["x", "1"]] });
    expect(b[3]).toEqual({ kind: "p", runs: [{ text: "Plain <b>text</b>" }] });
  });

  it("splits redline marks into runs", () => {
    expect(parseRuns("rate {-at 5-1/4-} {+by 1/2+} point")).toEqual([
      { text: "rate " },
      { text: "at 5-1/4", mark: "del" },
      { text: " " },
      { text: "by 1/2", mark: "ins" },
      { text: " point" },
    ]);
    expect(parseRuns("a {+b+}")).toEqual([{ text: "a " }, { text: "b", mark: "ins" }]);
  });
});

describe("redline", () => {
  const prior = "Recent indicators suggest that economic activity has been expanding at a solid pace.\n\nThe Committee decided to maintain the target range for the federal funds rate at 5-1/4 to 5-1/2 percent.";
  const current =
    "Recent indicators suggest that economic activity has continued to expand at a solid pace.\n\nThe Committee decided to lower the target range for the federal funds rate by 1/2 percentage point to 4-3/4 to 5 percent.";

  it("marks only what changed, paragraph by paragraph", () => {
    const { text, stats } = redline(prior, current);
    expect(text.split("\n\n")).toHaveLength(2);
    expect(text).toContain("{-maintain-} {+lower+}");
    expect(text).toContain("{-been expanding-} {+continued to expand+}");
    expect(text.startsWith("Recent indicators suggest that economic activity has")).toBe(true);
    expect(stats.unchanged).toBeGreaterThan(20);
  });

  it("rebuilds both statements exactly from the marks", () => {
    const { text } = redline(prior, current);
    expect(side(text, "ins")).toBe(norm(current));
    expect(side(text, "del").replace(/\n\n/g, " ")).toBe(norm(prior).replace(/\n\n/g, " "));
  });

  it("returns the text unmarked when nothing changed", () => {
    expect(redline(prior, prior).text).toBe(norm(prior));
    expect(redline(prior, prior).stats.deleted + redline(prior, prior).stats.inserted).toBe(0);
  });
});

describe("rules sheet", () => {
  it("reads penalty sizes and thresholds from the engine", () => {
    const sheet = rulesSheet();
    const risk = sheet.find((s) => s.title === "Risk rules that cost points")!.bullets!;
    const stop = risk.find((b) => b.label === "Drawdown stop")!.text;
    expect(stop).toContain(`${Math.round(activeDrawdownLimit("macro") * 100)}% macro`);
    expect(risk.find((b) => b.label === "Margin")!.text).toContain("20 to 60 points");
    expect(risk.find((b) => b.label === "Blow-up")!.text).toContain("35% below its peak");
  });

  it("fits the session when it is given", () => {
    const sheet = rulesSheet({ rounds: 4, leaderboardRounds: [1, 2, 3] });
    expect(sheet[0]!.text).toContain("through 4 rounds, each a market episode.");
    const board = sheet.find((s) => s.title === "How you are scored")!.bullets!.find((b) => b.label === "Leaderboard")!;
    expect(board.text).toBe("The leaderboard appears after rounds 1, 2 and 3 and at the end.");
  });

  it("covers every role and the spec's glossary", () => {
    expect(Object.keys(CARDS).sort()).toEqual(["balanced", "bank", "macro", "pension"]);
    expect(GLOSSARY.length).toBeGreaterThanOrEqual(20);
    expect(new Set(GLOSSARY.map((g) => g.term)).size).toBe(GLOSSARY.length);
    expect(ATTESTATION).toMatch(/^I will not coordinate/);
  });
});

describe("writer templates", () => {
  const dir = join(import.meta.dirname, "..", "templates");
  const briefings = readdirSync(dir).filter((f) => f.startsWith("Briefing-"));

  it("parse as briefings: a kicker, a title, and a table each", () => {
    expect(briefings.length).toBe(5);
    for (const f of briefings) {
      const kinds = parseBriefing(readFileSync(join(dir, f), "utf8")).map((b) => b.kind);
      expect(kinds.slice(0, 2), f).toEqual(["kicker", "title"]);
      expect(kinds, f).toContain("table");
    }
  });

  it("shows a redline in the FOMC template", () => {
    const blocks = parseBriefing(readFileSync(join(dir, "Briefing-FOMC.md"), "utf8"));
    const marks = blocks.flatMap((b) => (b.kind === "p" ? b.runs.map((r) => r.mark) : []));
    expect(marks).toContain("del");
    expect(marks).toContain("ins");
  });
});
