import { bp, pct } from "../lib/format.ts";
import type { Conn } from "../lib/net.ts";
import { Foot, PhoneHead, type PV, Section } from "./parts.tsx";

const marketLabel = (id: string): string =>
  id.startsWith("fictional:") ? "Fictional" : id.startsWith("table:") ? "Uploaded" : id.startsWith("historical:") ? id.split(":").slice(1).join(" to ") : id;

/** End of session: final standing and score parts, with each round's market revealed. */
export function Final({ v, offsetMs }: { v: PV; offsetMs: number; send: Conn<PV>["send"] }) {
  const st = v.final?.standing ?? null;
  return (
    <main class="phone">
      <PhoneHead v={v} offsetMs={offsetMs} phase="Final" />
      {st ? (
        <Section title={v.fund?.name ?? "Your fund"}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <span class="num" style={{ fontSize: 40, fontWeight: 500 }}>
              #{st.rank}
            </span>
            <span class="num" style={{ fontSize: 28 }}>
              {st.total.toFixed(0)} <span style={{ fontSize: 14 }} class="muted">of 1,000</span>
            </span>
          </div>
          <div class="stats two">
            <div>
              <span>Rounds (of 500)</span>
              <span class="v">{st.roundPoints.toFixed(0)}</span>
            </div>
            <div>
              <span>Risk-adjusted (of 300)</span>
              <span class="v">{st.riskAdjustedPoints.toFixed(0)}</span>
            </div>
            <div>
              <span>Forecasts (of 200)</span>
              <span class="v">{st.forecastPoints.toFixed(0)}</span>
            </div>
            <div>
              <span>Penalties</span>
              <span class={`v${st.penaltyPoints > 0 ? " warn" : ""}`}>{st.penaltyPoints > 0 ? `\u2212${st.penaltyPoints}` : "0"}</span>
            </div>
          </div>
          {!st.eligible && (
            <span class="warn" style={{ fontSize: 12 }}>
              {st.inactive ? "Not eligible for awards: every member missed two rounds in a row." : "Not eligible for awards (sanction or review outcome)."}
            </span>
          )}
        </Section>
      ) : (
        <Section title="Final">
          <span class="muted">The session has ended.</span>
        </Section>
      )}
      <Section title="The rounds, revealed">
        <table class="grid" style={{ fontSize: 13 }}>
          <thead>
            <tr>
              <th scope="col">Round</th>
              <th scope="col">Market</th>
              <th scope="col" class="n">
                10y
              </th>
              <th scope="col" class="n">
                Peak VIX
              </th>
            </tr>
          </thead>
          <tbody>
            {(v.final?.rounds ?? []).map((r) =>
              r ? (
                <tr>
                  <td class="num">{r.round}</td>
                  <td style={{ fontSize: 12 }}>{"episodeId" in r ? marketLabel(String(r.episodeId)) : ""}</td>
                  <td class="n">{bp(r.tenYearMoveBp)}</td>
                  <td class="n">{Math.round(r.peakVix)}</td>
                </tr>
              ) : null,
            )}
          </tbody>
        </table>
      </Section>
      <Foot note={`Thanks for playing. Return ${v.lastResult ? pct(v.lastResult.fundReturn, 1, true) : "n/a"} in the last round.`} />
    </main>
  );
}
