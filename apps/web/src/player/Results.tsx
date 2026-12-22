import { stressMultiplier } from "@stop-out/engine";
import { BENCHMARK_LABEL } from "@stop-out/content";
import { bp, pct, usd, yieldPct } from "../lib/format.ts";
import type { Conn } from "../lib/net.ts";
import { EventCard, Foot, PhoneHead, type PV, Section } from "./parts.tsx";

type Props = { v: PV; offsetMs: number; send: Conn<PV>["send"] };

const ROWS = [
  ["w2", "2y", "2y"],
  ["w10", "10y", "10y"],
  ["w30", "30y", "30y"],
  ["equityFutures", "S&P", null],
  ["steepener", "2s10s", null],
] as const;

/** Results (Phone_Results mockup): your share's P&L, the fund against its benchmark, P&L by instrument, and what happened. */
/** Losses in orange and gains in green, as in the Phone_Results mockup; a class suffix. */
const tone = (x: number): string => (x < -1e-9 ? " warn" : x > 1e-9 ? " gain" : "");

export function Results({ v, offsetMs }: Props) {
  const f = v.fund!;
  const r = v.lastResult;
  if (!r || r.round !== v.room.round) {
    return (
      <main class="phone">
        <PhoneHead v={v} offsetMs={offsetMs} phase="Results" />
        <Foot note="Results are being computed." />
      </main>
    );
  }
  const me = r.me;
  const pnl = me ? me.capitalEnd - me.capitalBase : r.pnlUsd;
  const excess = r.benchmarkReturn === null ? null : r.fundReturn - r.benchmarkReturn;
  const s = r.market?.startCurve;
  const e = r.market?.endCurve;
  const move = (t: "2y" | "10y" | "30y") => (s && e ? (e[t] - s[t]) * 1e4 : null);
  const nextBoard = v.room.leaderboardRounds.find((x) => x > v.room.round);
  const ddNow = f.members.find((x) => x.playerId === v.me.playerId);
  const dd = ddNow ? ddNow.activeIndex / ddNow.activePeak - 1 : 0;
  const events: { title: string; body?: string; warn?: boolean }[] = [];
  if (r.fundAward > 0 && r.stopOut !== null)
    events.push({ title: `Auction: fund filled ${usd(r.fundAward)} at ${yieldPct(r.stopOut, 3)}`, body: me && me.award > 0 ? `Your share of the fill: ${usd(me.award)}.` : "None of the fill was assigned to you." });
  if (r.margin && r.margin.variationMargin > 0) {
    events.push(
      r.margin.met
        ? { title: "Margin call met: no penalty", body: `Fund needed ${usd(r.margin.variationMargin)} at the worst point; its buffer held ${usd(r.margin.buffer)}.` }
        : { title: `Margin shortfall: −${r.margin.penaltyPoints} points`, body: `Fund needed ${usd(r.margin.variationMargin)}; it was ${usd(r.margin.shortfall)} short and sold bonds at a forced-sale cost.`, warn: true },
    );
  }
  if (r.penalties.blowUps > 0) events.push({ title: "Blow-up: −100 points", body: "Capital went below zero. The fund relaunches at 25% of its starting capital.", warn: true });
  if (me?.drawdownStop || r.penalties.drawdownStops > 0)
    events.push({ title: "Drawdown stop: −20 points", body: "Positions run at half size next round, until the loss recovers.", warn: true });
  else if (dd < 0) events.push({ title: `Drawdown ${pct(dd, 1)} from peak`, body: `stop at −${(f.drawdownLimit * 100).toFixed(0)}%${dd < -0.6 * f.drawdownLimit ? ". A similar round would trigger your drawdown stop." : ""}`, warn: dd < -0.6 * f.drawdownLimit });
  if (r.bank?.run) events.push({ title: "Deposit run", body: "Depositors withdrew; the bank sold bonds and realized hidden losses.", warn: true });
  else if (r.bank && r.bank.unrealized < 0) events.push({ title: `Hidden losses ${usd(r.bank.unrealized)}`, body: `Held-to-maturity losses not yet realized. Run probability next round: ${pct(r.bank.runProbability)}.` });

  return (
    <main class="phone">
      <PhoneHead v={v} offsetMs={offsetMs} phase="Results" />
      <Section label="Summary">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <span style={{ fontSize: 13 }} class="muted">
            Your share
          </span>
          <span class="num" style={{ fontSize: 32, fontWeight: 500, color: pnl < 0 ? "var(--warn)" : "var(--accent)" }}>
            {usd(pnl, { plus: true })}
          </span>
        </div>
        <div class="stats">
          <div>
            <span>Return</span>
            <span class={`v${tone(r.fundReturn)}`}>{pct(r.fundReturn, 2, true)}</span>
          </div>
          <div>
            <span>{BENCHMARK_LABEL[f.role]}</span>
            <span class={`v${r.benchmarkReturn === null ? "" : tone(r.benchmarkReturn)}`}>{r.benchmarkReturn === null ? "n/a" : pct(r.benchmarkReturn, 2, true)}</span>
          </div>
          <div>
            <span>Excess</span>
            <span class={`v${excess !== null && excess < 0 ? " warn" : ""}`}>{excess === null ? "n/a" : pct(excess, 2, true)}</span>
          </div>
        </div>
      </Section>
      {me && (
        <Section title="P&L by instrument">
          <table class="grid" style={{ fontSize: 13 }}>
            <thead>
              <tr>
                <th scope="col">Position</th>
                <th scope="col" class="n">
                  Yield move
                </th>
                <th scope="col" class="n">
                  P&L
                </th>
              </tr>
            </thead>
            <tbody>
              {ROWS.filter(([k]) => me.applied[k] !== 0 || me.components[k] !== 0).map(([k, label, tenor]) => {
                const mv = tenor ? move(tenor) : null;
                return (
                  <tr>
                    <th scope="row" style={{ fontWeight: 400 }}>
                      {label} · {Math.round(me.applied[k] * 100)}%
                    </th>
                    <td class="n">{mv === null ? (k === "equityFutures" && me.applied[k] !== 0 ? pct(me.components[k] / me.applied[k], 1, true) : "") : bp(mv)}</td>
                    <td class={`n${tone(me.components[k])}`}>{usd(me.components[k] * me.capitalBase, { plus: true })}</td>
                  </tr>
                );
              })}
              {me.components.repo !== 0 && (
                <tr>
                  <th scope="row" style={{ fontWeight: 400 }}>
                    Repo · {Math.round((1 - me.applied.w2 - me.applied.w10 - me.applied.w30) * 100)}%
                  </th>
                  <td class="n">bills +{f.repoSpreadBp}</td>
                  <td class={`n${tone(me.components.repo)}`}>{usd(me.components.repo * me.capitalBase, { plus: true })}</td>
                </tr>
              )}
              {me.components.cash !== 0 && (
                <tr>
                  <th scope="row" style={{ fontWeight: 400 }}>
                    Cash
                  </th>
                  <td class="n">bills</td>
                  <td class={`n${tone(me.components.cash)}`}>{usd(me.components.cash * me.capitalBase, { plus: true })}</td>
                </tr>
              )}
              <tr>
                <th scope="row" style={{ fontWeight: 400 }}>
                  Trading cost
                </th>
                <td class="n">{r.market?.vixStart ? `×${stressMultiplier(r.market.vixStart).toFixed(1)}` : ""}</td>
                <td class={`n${tone(-me.tradingCostUsd - me.forcedSaleCostUsd)}`}>{usd(-me.tradingCostUsd - me.forcedSaleCostUsd)}</td>
              </tr>
            </tbody>
          </table>
        </Section>
      )}
      {events.length > 0 && (
        <Section title="This round">
          {events.map((x) => (
            <EventCard title={x.title} body={x.body} warn={x.warn ?? false} />
          ))}
        </Section>
      )}
      <Foot note={`Debrief is on the shared screen.${nextBoard ? ` Leaderboard after round ${nextBoard}.` : ""}`}>
        {v.standing && (
          <span style={{ fontSize: 14, textAlign: "center" }}>
            Leaderboard: <span class="num">#{v.standing.rank}</span> of {v.standing.of} · <span class="num">{v.standing.total.toFixed(0)}</span> points
          </span>
        )}
      </Foot>
    </main>
  );
}
