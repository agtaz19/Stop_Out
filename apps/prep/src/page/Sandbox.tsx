import { checkAllocation, MANDATES, type Regime, REGIMES, type Role, type SleeveWeights, stressMultiplier, type Tier, windowStart } from "@stop-out/engine";
import { useMemo, useState } from "preact/hooks";
import { bp, num, pct, signedPct, signedUsd, usd, yieldPct } from "../format.ts";
import { runSandbox, type SandboxInput, type SandboxResult, startingWeights, TIER_DEFAULT } from "../sandbox.ts";
import { practiceWindow, windowFacts } from "../windows.ts";
import { DataTable } from "./App.tsx";

type Key = keyof SleeveWeights;
const KEYS: ReadonlyArray<[Key, string, string]> = [
  ["w2", "2y notes", "Funded; good collateral"],
  ["w10", "10y notes", "Funded; repo above 100% of bonds"],
  ["w30", "30y bonds", "Funded; the longest duration"],
  ["equityFutures", "S&P futures", "Unfunded; 8% initial margin"],
  ["steepener", "2s10s steepener", "Unfunded; macro only"],
];
const TENORS = ["3m", "2y", "5y", "10y", "30y"] as const;
const ROLE_LABEL: Record<Role, string> = { macro: "Macro", bank: "Bank", pension: "Pension", balanced: "Balanced" };
const TIER_LABEL: Record<Tier, string> = { small: "Small ($5M to $25M)", mid: "Mid ($50M to $150M)", large: "Large ($250M to $1B)" };

const toPct = (w: SleeveWeights): Record<Key, string> => Object.fromEntries(KEYS.map(([k]) => [k, String(Math.round(w[k] * 1000) / 10)])) as Record<Key, string>;
const parse = (s: string): number | null => {
  if (s.trim() === "") return 0;
  const x = Number(s);
  return Number.isFinite(x) ? x : null;
};

export function Sandbox() {
  const [role, setRole] = useState<Role>("macro");
  const [tier, setTier] = useState<Tier>("mid");
  const [capitalM, setCapitalM] = useState(String(TIER_DEFAULT.mid / 1e6));
  const [regime, setRegime] = useState<Regime>("calm");
  const [w, setW] = useState<Record<Key, string>>(toPct(startingWeights("macro")));
  const [tag, setTag] = useState<"afs" | "htm">("afs");
  const [lower, setLower] = useState("");
  const [upper, setUpper] = useState("");
  const [mode, setMode] = useState<"none" | "competitive" | "noncompetitive">("none");
  const [bids, setBids] = useState([{ y: "", s: "" }, { y: "", s: "" }, { y: "", s: "" }]);
  const [ncSize, setNcSize] = useState("");
  const [result, setResult] = useState<SandboxResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const p = practiceWindow(regime);
  const f = windowFacts(p.window);
  const capital = (parse(capitalM) ?? 0) * 1e6;
  const weights = useMemo(() => {
    const out = {} as SleeveWeights;
    for (const [k] of KEYS) {
      const x = parse(w[k]);
      if (x === null) return null;
      out[k] = x / 100;
    }
    return out;
  }, [w]);
  const live = weights && capital > 0 ? checkAllocation(role, weights, capital, windowStart(p.window).curve, stressMultiplier(f.vixStart)) : null;

  const changeRole = (r: Role) => {
    setRole(r);
    setW(toPct(startingWeights(r)));
    setResult(null);
  };
  const reset = () => setResult(null);

  const run = () => {
    setError(null);
    if (!weights) return setError("Every weight must be a number.");
    if (!(capital > 0)) return setError("Capital must be a positive number of millions.");
    const input: SandboxInput = { role, tier, capital, regime, weights, bankTag: tag };
    const lo = lower.trim() === "" ? null : parse(lower);
    const hi = upper.trim() === "" ? null : parse(upper);
    if ((lo === null) !== (hi === null)) return setError("Give both ends of the forecast range, or neither.");
    if (lo !== null && hi !== null) {
      if (!(lo < hi)) return setError("The low end of the forecast must be below the high end.");
      input.forecast = { lower: lo / 100, upper: hi / 100 };
    }
    if (mode === "competitive") {
      const list = bids.filter((b) => b.y.trim() !== "" || b.s.trim() !== "").map((b) => ({ yield: (parse(b.y) ?? NaN) / 100, size: (parse(b.s) ?? NaN) * 1e6 }));
      if (list.length === 0 || list.some((b) => !(b.yield > 0) || !(b.size > 0))) return setError("Each competitive bid needs a yield and a size.");
      input.auction = { mode: "competitive", bids: list };
    } else if (mode === "noncompetitive") {
      const s = parse(ncSize);
      if (!(s !== null && s > 0)) return setError("A non-competitive bid needs a size.");
      input.auction = { mode: "noncompetitive", size: s * 1e6 };
    }
    setResult(runSandbox(input));
  };

  return (
    <div class="sandbox">
      <p class="muted">
        Pick a fund and a practice window, set your weights the way you would on your phone, and run the round. Your fund is ranked against 40 practice funds of every role and size,
        trading the same window.
      </p>
      <div class="sb-grid">
        <fieldset class="panel">
          <legend>Fund</legend>
          <label>
            Role
            <select class="field" value={role} onChange={(e) => changeRole((e.target as HTMLSelectElement).value as Role)}>
              {(Object.keys(MANDATES) as Role[]).map((r) => (
                <option value={r}>{ROLE_LABEL[r]}</option>
              ))}
            </select>
          </label>
          <label>
            Size
            <select
              class="field"
              value={tier}
              onChange={(e) => {
                const t = (e.target as HTMLSelectElement).value as Tier;
                setTier(t);
                setCapitalM(String(TIER_DEFAULT[t] / 1e6));
                reset();
              }}
            >
              {(Object.keys(TIER_DEFAULT) as Tier[]).map((t) => (
                <option value={t}>{TIER_LABEL[t]}</option>
              ))}
            </select>
          </label>
          <label>
            Capital ($M)
            <input class="field" inputMode="decimal" value={capitalM} onInput={(e) => (setCapitalM((e.target as HTMLInputElement).value), reset())} />
          </label>
          <label>
            Practice window
            <select class="field" value={regime} onChange={(e) => (setRegime((e.target as HTMLSelectElement).value as Regime), reset())}>
              {REGIMES.map((r) => (
                <option value={r}>{practiceWindow(r).label}</option>
              ))}
            </select>
          </label>
          <p class="note">{p.note}</p>
          <p class="note">
            {f.days} trading days, about {num(f.dtYears * 12, 1)} months. VIX {num(f.vixStart, 0)} at the open.
          </p>
          <DataTable t={{ caption: "Curve at the open", head: ["Maturity", "Yield"], rows: TENORS.map((k) => [k, yieldPct(f.start[k], 2)]) }} />
        </fieldset>

        <fieldset class="panel">
          <legend>Weights (% of capital)</legend>
          {KEYS.filter(([k]) => k !== "steepener" || MANDATES[role].steepener).map(([k, label, hint]) => (
            <label class="row-field">
              <span>
                {label}
                <small>{hint}</small>
              </span>
              <input
                class="field"
                inputMode="decimal"
                aria-invalid={parse(w[k]) === null ? "true" : "false"}
                value={w[k]}
                onInput={(e) => (setW({ ...w, [k]: (e.target as HTMLInputElement).value }), reset())}
              />
            </label>
          ))}
          <button type="button" class="btn" onClick={() => (setW(toPct(startingWeights(role))), reset())}>
            Reset to the benchmark
          </button>
          {role === "bank" && (
            <label>
              New bonds booked as
              <select class="field" value={tag} onChange={(e) => (setTag((e.target as HTMLSelectElement).value as "afs" | "htm"), reset())}>
                <option value="afs">Available for sale (marked to market)</option>
                <option value="htm">Held to maturity (at cost)</option>
              </select>
            </label>
          )}
          {live && <LiveCheck c={live} />}
        </fieldset>

        <fieldset class="panel">
          <legend>Forecast and auction</legend>
          <span class="note">The fund's 80% range for the 10y yield at the end of the window, in %. Optional.</span>
          <div class="pair">
            <label>
              Low
              <input class="field" inputMode="decimal" value={lower} onInput={(e) => (setLower((e.target as HTMLInputElement).value), reset())} />
            </label>
            <label>
              High
              <input class="field" inputMode="decimal" value={upper} onInput={(e) => (setUpper((e.target as HTMLInputElement).value), reset())} />
            </label>
          </div>
          <label>
            10y auction bid
            <select class="field" value={mode} onChange={(e) => (setMode((e.target as HTMLSelectElement).value as typeof mode), reset())}>
              <option value="none">No auction</option>
              <option value="competitive">Competitive (yield and size)</option>
              <option value="noncompetitive">Non-competitive (size only)</option>
            </select>
          </label>
          {mode !== "none" && <span class="note">The when-issued 10y is {yieldPct(f.start["10y"])}. An award is added to your 10y weight.</span>}
          {mode === "competitive" &&
            bids.map((b, i) => (
              <div class="pair">
                <label>
                  Yield %
                  <input class="field" inputMode="decimal" value={b.y} onInput={(e) => (setBids(bids.map((x, j) => (j === i ? { ...x, y: (e.target as HTMLInputElement).value } : x))), reset())} />
                </label>
                <label>
                  Size $M
                  <input class="field" inputMode="decimal" value={b.s} onInput={(e) => (setBids(bids.map((x, j) => (j === i ? { ...x, s: (e.target as HTMLInputElement).value } : x))), reset())} />
                </label>
              </div>
            ))}
          {mode === "noncompetitive" && (
            <label>
              Size $M (up to $10M)
              <input class="field" inputMode="decimal" value={ncSize} onInput={(e) => (setNcSize((e.target as HTMLInputElement).value), reset())} />
            </label>
          )}
          <button type="button" class="btn-primary" onClick={run}>
            Run the round
          </button>
          {error && (
            <span role="alert" class="warn">
              {error}
            </span>
          )}
        </fieldset>
      </div>
      {result && <Results r={result} />}
    </div>
  );
}

function LiveCheck({ c }: { c: ReturnType<typeof checkAllocation> }) {
  const share = c.marginBuffer <= 0 ? 1 : c.bufferBp === Infinity ? 0 : Math.max(0, Math.min(1, 100 / c.bufferBp));
  return (
    <div class="live">
      <div class="live-row">
        <span>Margin bar</span>
        <span class="num">{c.bufferBp === Infinity ? "no call possible" : c.marginBuffer <= 0 ? "cannot be margined" : `absorbs ${bp(c.bufferBp)}`}</span>
      </div>
      <div class={`bar${share > 0.9 ? " is-warn" : ""}`} role="meter" aria-label="Margin used against a 100bp rise" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
        <div style={{ width: `${share * 100}%` }} />
      </div>
      <span class="note">
        {usd(c.marginBuffer)} spare after haircuts and {usd(c.initialMargin)} of initial margin. DV01 ${num(c.dv01Per100M / 1000, 0)}k per $100M; gross {num(c.gross)}x. The bar fills as the
        absorbable rise falls toward 100bp.
      </span>
      {c.violations.length > 0 && (
        <ul class="violations" role="alert">
          {c.violations.map((v) => (
            <li>{v}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

const LINES: ReadonlyArray<[keyof NonNullable<SandboxResult["round"]>["pnlUsd"], string]> = [
  ["w2", "2y notes"],
  ["w10", "10y notes"],
  ["w30", "30y bonds"],
  ["equityFutures", "S&P futures"],
  ["steepener", "2s10s steepener"],
  ["cash", "Cash"],
  ["repo", "Repo financing"],
  ["tradingCost", "Trading cost"],
];

function Results({ r }: { r: SandboxResult }) {
  const f = windowFacts(practiceWindow(r.regime).window);
  const x = r.round;
  return (
    <section class="results" aria-live="polite">
      <h3>Result</h3>
      {r.auction && (
        <div class="callout">
          <b>Auction.</b> {usd(r.auction.offering, 0)} offered at a when-issued {yieldPct(r.auction.whenIssued)}. Stop-out {yieldPct(r.auction.stopOut)}, tail {bp(r.auction.tailBp, 1)}, bid-to-cover{" "}
          {num(r.auction.bidToCover)}x.{" "}
          {!r.auction.ok ? <span class="warn">Bid refused: {r.auction.violations.join("; ")}.</span> : r.auction.award > 0 ? `You were awarded ${usd(r.auction.award)}, an entry gain of ${signedUsd(r.auction.entryGainUsd, 2)}.` : "Your bid was not filled."}
        </div>
      )}
      {!x ? (
        <div class="callout warn-box">
          <b>The phone would not accept this book.</b>
          <ul>
            {r.check.violations.map((v) => (
              <li>{v}</li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <div class="stats">
            <Stat label="Return" value={signedPct(x.fundReturn)} tone={x.fundReturn < 0 ? "warn" : "gain"} />
            <Stat label="Benchmark" value={signedPct(x.benchmarkReturn)} />
            <Stat label="Excess" value={signedPct(x.activeReturn)} tone={x.activeReturn < 0 ? "warn" : "gain"} />
            <Stat label="Normalized" value={num(x.normalizedExcess)} />
            <Stat label="Rank" value={`${x.rank} of ${r.field}`} />
            <Stat label="Round points" value={`${num(x.roundPoints, 1)} / ${num(x.perRound, 1)}`} />
          </div>
          <DataTable
            t={{
              caption: "P&L by instrument",
              head: ["", "Dollars", "Return"],
              rows: [...LINES.filter(([k]) => x.pnlUsd[k] !== 0).map(([k, label]) => [label, signedUsd(x.pnlUsd[k], 2), signedPct(x.pnlUsd[k] / r.capital)]), ["Total", signedUsd(x.totalPnlUsd, 2), signedPct(x.fundReturn)]],
            }}
          />
          <ul class="checks">
            <li class={x.margin.met ? "" : "warn"}>
              <b>Margin.</b>{" "}
              {x.margin.variationMargin > 0
                ? `Call of ${usd(x.margin.variationMargin)} at the worst point against ${usd(x.margin.buffer)}. ${x.margin.met ? "Met." : `Short ${usd(x.margin.shortfall)}: positions were sold at the worst prices, costing ${usd(x.forcedSaleCostUsd, 2)}, and the fund loses ${x.margin.penaltyPoints} points.`}`
                : "No call."}
            </li>
            <li class={x.drawdownStop ? "warn" : ""}>
              <b>Drawdown stop.</b> At {pct(x.drawdownLimit, 0)} below the active peak.{" "}
              {x.drawdownStop ? "Hit: half capital next round and −20 points." : `Not hit; this round left you ${pct(Math.max(0, -x.activeReturn), 1)} below.`}
            </li>
            {x.blowUp && (
              <li class="warn">
                <b>Blow-up.</b> The fund is liquidated and relaunched at a quarter of its size, −100 points.
              </li>
            )}
            {x.bank && (
              <li>
                <b>Bank.</b> Unrealized HTM {usd(x.bank.unrealized)}; run chance {pct(x.bank.runProbability, 1)}.
                {x.bank.run ? ` A run happened, making ${usd(x.bank.realizedHtm)} of HTM loss real.` : ""}
                {x.bank.unrealized !== 0 ? ` Marked to market, as at the end of the game, this round's excess would be ${signedPct(x.bank.excessIfMarked)}.` : ""}
              </li>
            )}
            {r.forecast && (
              <li>
                <b>Forecast.</b> The 10y ended at {yieldPct(r.forecast.outcome)}. Interval score {num(r.forecast.intervalScoreBp, 0)}, percentile {pct(r.forecast.percentile, 0)}:{" "}
                {num(r.forecast.points, 1)} forecast points.
              </li>
            )}
          </ul>
          <DataTable
            t={{
              caption: "What the market did",
              head: ["", ...TENORS, "VIX peak", "S&P"],
              rows: [
                ["Open", ...TENORS.map((k) => yieldPct(f.start[k], 2)), num(f.vixStart, 0), ""],
                ["Close", ...TENORS.map((k) => yieldPct(f.end[k], 2)), num(f.vixPeak, 0), f.equityChange === null ? "n/a" : signedPct(f.equityChange, 1)],
              ],
            }}
          />
        </>
      )}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "warn" | "gain" }) {
  return (
    <div class="stat">
      <span>{label}</span>
      <span class={`num v${tone ? ` ${tone}` : ""}`}>{value}</span>
    </div>
  );
}
