import type { HostView } from "@stop-out/server/protocol";
import qrcode from "qrcode-generator";
import { BriefingText } from "../lib/BriefingText.tsx";
import { bp, PHASE_LABEL, ROLE_LABEL, TIER_LABEL, usdM, yieldPct } from "../lib/format.ts";
import { takeKey } from "../lib/identity.ts";
import { useRoom } from "../lib/net.ts";
import { remainingMs, useNow } from "../lib/time.ts";
import { CurveChart, curveMoveLabel } from "./Curve.tsx";
import { Callout, MonitorHead, ShareRow, Stage } from "./Stage.tsx";

type HV = HostView;
type Props = { v: HV; offsetMs: number };

/** The shared monitor, for a projector or a screen share. Opened from the console with the host key. */
export default function HostApp({ code }: { code: string }) {
  return <Monitor code={code} role="host" />;
}

export function Monitor({ code, role }: { code: string; role: "host" | "spectator" }) {
  const key = takeKey("host", code);
  const conn = useRoom<HV>(key ? { room: code, role, key } : null);
  const v = conn.view;
  if (!key) return <Message text="This screen needs the host link from the facilitator console." />;
  if (!v) return <Message text={conn.status === "refused" ? `The server refused this screen: ${conn.error}.` : "Connecting…"} />;
  const p = { v, offsetMs: conn.offsetMs };
  return (
    <Stage>
      <Screen {...p} />
      {v.announcement && <div class="mon-announce">{v.announcement.text}</div>}
      {conn.status !== "live" && <div style={{ position: "absolute", top: 90, right: 48, fontSize: 18, color: "var(--warn)" }}>Reconnecting…</div>}
    </Stage>
  );
}

function Message({ text }: { text: string }) {
  return (
    <Stage>
      <div style={{ margin: "auto", fontSize: 32, color: "var(--muted)" }}>{text}</div>
    </Stage>
  );
}

const timer = (p: Props) => ({ endsAt: p.v.room.endsAt, pausedRemainingMs: p.v.room.pausedRemainingMs, offsetMs: p.offsetMs });
const roundLeft = (v: HV) => `ROUND ${v.room.round} OF ${v.room.rounds}`;

function Screen(p: Props) {
  const now = useNow(500);
  const { v } = p;
  switch (v.room.phase) {
    case "lobby":
      return <Lobby {...p} />;
    case "briefing":
    case "privateForecast":
    case "huddle":
      return <Briefing {...p} />;
    case "auctionBidding":
      return <AuctionOpen {...p} />;
    case "trading":
      return v.auction ? <AuctionResults {...p} /> : <Status {...p} />;
    case "forecast":
      return <Status {...p} />;
    case "debrief": {
      // When a leaderboard is due, it takes the second half of the debrief.
      const left = remainingMs(v.room, now, p.offsetMs) ?? 0;
      const total = (v.room.phaseSeconds.debrief ?? 90) * 1000;
      return v.leaderboard && left < total / 2 ? <Leaderboard {...p} /> : <Resolve {...p} />;
    }
    case "final":
      return <Leaderboard {...p} />;
    default:
      return <Status {...p} />;
  }
}

function Lobby({ v }: Props) {
  const url = `${location.origin}/join/${v.room.code}`;
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();
  const cells: string[] = [];
  for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (qr.isDark(r, c)) cells.push(`M${c},${r}h1v1h-1z`);
  return (
    <>
      <MonitorHead left={v.room.name || "Stop-Out"} phase="JOIN" />
      <main class="mon-main" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 520px", gap: 64, alignItems: "center" }}>
        <section style={{ display: "flex", flexDirection: "column", gap: 28 }}>
          <p class="mon-kicker">On your phone, go to</p>
          <span class="num" style={{ fontSize: 44 }}>{location.host}/join</span>
          <p class="mon-kicker">Room code</p>
          <span class="num" style={{ fontSize: 132, fontWeight: 600, letterSpacing: 16, lineHeight: 1 }}>
            {v.room.code}
          </span>
          <span style={{ fontSize: 22, color: "var(--muted)" }}>Join solo or as a team of 2 to 5. One teammate creates the team; the others enter its code.</span>
        </section>
        <aside style={{ display: "flex", flexDirection: "column", gap: 24, alignItems: "center" }}>
          <svg width="420" height="420" viewBox={`-2 -2 ${n + 4} ${n + 4}`} role="img" aria-label={`QR code for ${url}`} style={{ background: "#F0FAF4" }} shape-rendering="crispEdges">
            <path d={cells.join("")} fill="#05140A" />
          </svg>
          <div style={{ display: "flex", gap: 48, fontSize: 24 }}>
            <span>
              <span class="num" style={{ fontSize: 40 }}>
                {v.counts.players.joined}
              </span>{" "}
              joined
            </span>
            <span>
              <span class="num" style={{ fontSize: 40 }}>
                {v.counts.players.approved}
              </span>{" "}
              approved
            </span>
          </div>
        </aside>
      </main>
      <footer class="mon-foot">
        <span>{v.room.registrationOpen ? "Registration is open." : `Registration closed. ${v.counts.funds} funds assigned.`}</span>
        <span>{v.room.rounds} rounds</span>
      </footer>
    </>
  );
}

function MarketPanel({ v }: { v: HV }) {
  const m = v.market;
  if (!m) return null;
  const rows: [string, string, boolean?][] = [
    ["3m bill", yieldPct(m.curve["3m"])],
    ["2y", yieldPct(m.curve["2y"])],
    ["10y", yieldPct(m.curve["10y"])],
    ["30y", yieldPct(m.curve["30y"])],
    ["2s10s", bp((m.curve["10y"] - m.curve["2y"]) * 1e4)],
    ["S&P 500 (indexed)", "100.0"],
    ["VIX", m.stress > 1.05 ? `${Math.round(m.vix)} · stress ×${m.stress.toFixed(1)}` : `${Math.round(m.vix)}`, m.stress > 1.05],
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <h2 class="mon-kicker" style={{ marginBottom: 8 }}>
        Market at release
      </h2>
      {rows.map(([k, val, warn], i) => (
        <div class="mon-row" style={i === rows.length - 1 ? { borderBottom: "none" } : undefined}>
          <span>{k}</span>
          <span class="num" style={warn ? { color: "var(--warn)" } : undefined}>
            {val}
          </span>
        </div>
      ))}
    </div>
  );
}

function nextLine(v: HV): string {
  const t = v.room.phaseSeconds;
  const parts = [`huddle ${t.huddle}s`];
  if (v.room.auctionRounds.includes(v.room.round)) parts.push(`auction ${t.auctionBidding}s`);
  parts.push(`trading ${t.trading}s`);
  return `Next: ${parts.join(", ")}.`;
}

/** Briefing, private forecast, and huddle (Monitor_Briefing mockup). */
function Briefing(p: Props) {
  const { v } = p;
  const m = v.market;
  const sub = v.counts.submissions;
  const callout =
    v.room.phase === "briefing"
      ? { title: `Last ${v.room.phaseSeconds.privateForecast}s after this: enter your own 10y forecast on your phone.`, body: nextLine(v) }
      : v.room.phase === "privateForecast"
        ? { title: "Enter your own 10y forecast on your phone now.", body: `${sub?.memberForecasts ?? 0} forecasts locked. ${nextLine(v)}` }
        : { title: "Huddle: compare forecasts with your team.", body: `Desk heads may move capital between members.${v.room.auctionRounds.includes(v.room.round) ? " Auction bids next." : " Trading next."}` };
  return (
    <>
      <MonitorHead left={roundLeft(v)} phase={(PHASE_LABEL[v.room.phase] ?? v.room.phase).toUpperCase()} code={v.room.code} timer={timer(p)} />
      <main class="mon-main" style={{ display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)", gap: 48 }}>
        <section aria-label="Release" style={{ display: "flex", flexDirection: "column", gap: 18, minWidth: 0 }}>
          {m?.briefing ? (
            <BriefingText text={m.briefing} size="monitor" />
          ) : (
            <>
              <p class="mon-kicker">Round {v.room.round}</p>
              <h1 class="title" style={{ fontSize: 30 }}>
                No release this round
              </h1>
              <p style={{ margin: 0, fontSize: 20, color: "var(--muted)" }}>Read the market at release. {m ? `The round runs ${m.tradingDays} trading days.` : ""}</p>
            </>
          )}
        </section>
        <aside aria-label="Market at release" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <MarketPanel v={v} />
          <div style={{ marginTop: "auto" }}>
            <Callout title={callout.title} body={callout.body} />
          </div>
        </aside>
      </main>
    </>
  );
}

function AuctionOpen(p: Props) {
  const { v } = p;
  const a = v.market?.auction;
  return (
    <>
      <MonitorHead left={roundLeft(v)} phase="AUCTION" code={v.room.code} timer={timer(p)} />
      <main class="mon-main" style={{ display: "grid", gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)", gap: 56 }}>
        <section style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <h1 class="title" style={{ fontSize: 40, fontWeight: 800 }}>
            10-Year Note
          </h1>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 26 }}>
            <tbody>
              <Row label="Offering" value={a ? usdM(a.offering) : "n/a"} first strong />
              <Row label="When-issued" value={a ? `${(a.whenIssued * 100).toFixed(3)}%` : "n/a"} />
              <Row label="Bids in" value={`${v.counts.submissions?.bids ?? 0} of ${v.counts.funds} funds`} />
            </tbody>
          </table>
        </section>
        <aside style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ marginTop: "auto" }}>
            <Callout title="Desk heads: submit sealed bids on your phone." body="Everyone filled pays the stop-out yield. Results show here before trading opens." />
          </div>
        </aside>
      </main>
    </>
  );
}

function Row({ label, value, first, strong, tone }: { label: string; value: string; first?: boolean; strong?: boolean; tone?: "warn" }) {
  return (
    <tr style={{ borderTop: first ? "2px solid var(--line-strong)" : "1px solid var(--line)", height: 60 }}>
      <th scope="row" style={{ textAlign: "left", fontWeight: strong || tone ? 600 : 400 }}>
        {label}
      </th>
      <td class="num" style={{ textAlign: "right", fontWeight: strong || tone ? 600 : 400, color: tone ? "var(--warn)" : undefined }}>
        {value}
      </td>
    </tr>
  );
}

const SHARE_COLORS = [
  ["indirect", "Indirect", "#4ADE80"],
  ["direct", "Direct", "#1F7A45"],
  ["dealer", "Primary dealers", "#F0FAF4"],
  ["nonCompetitive", "Non-competitive", "#A3B8AA"],
] as const;

/** Auction results (Monitor_Auction mockup), shown while trading runs. */
function AuctionResults(p: Props) {
  const { v } = p;
  const a = v.auction!;
  const tail = a.tailBp;
  const tone = tail > 1 ? `Weak: cleared ${tail.toFixed(1)}bp above when-issued.` : tail > 0.05 ? `Mildly weak: cleared ${tail.toFixed(1)}bp above when-issued.` : tail < -0.05 ? `Strong: stopped through when-issued by ${Math.abs(tail).toFixed(1)}bp.` : "On the screws: cleared at when-issued.";
  const impact = a.tailImpactBp;
  const sub = v.counts.submissions;
  return (
    <>
      <MonitorHead left={roundLeft(v)} phase="AUCTION RESULTS" code={v.room.code} timer={timer(p)} timerLabel="Trading closes in" />
      <main class="mon-main" style={{ display: "grid", gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)", gap: 56 }}>
        <section aria-label="Results table" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <h1 class="title" style={{ fontSize: 40, fontWeight: 800, letterSpacing: -0.5 }}>
            10-Year Note
          </h1>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 26 }}>
            <tbody>
              <Row label="High yield (stop-out)" value={`${(a.stopOut * 100).toFixed(3)}%`} first strong />
              <Row label="When-issued at close" value={`${(a.whenIssued * 100).toFixed(3)}%`} />
              <Row label="Tail" value={bp(tail, 1)} {...(tail > 0.05 ? { tone: "warn" as const } : { strong: true })} />
              <Row label="Bid-to-cover" value={a.bidToCover.toFixed(2)} />
              <Row label="Allotted at high" value={`${(a.allottedAtHigh * 100).toFixed(2)}%`} />
              <Row label="Offered / tendered" value={`${usdM(a.offering)} / ${usdM(a.tendered)}`} />
            </tbody>
          </table>
          {sub && (
            <span style={{ fontSize: 20, color: "var(--muted)", marginTop: "auto" }}>
              Trading now: {sub.allocations} of {v.counts.funds} funds have entries in.
            </span>
          )}
        </section>
        <section aria-label="Who was awarded" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <h2 class="mon-kicker" style={{ fontSize: 20 }}>
            Share of accepted
          </h2>
          <div role="img" aria-label={`Accepted shares: ${SHARE_COLORS.map(([k, l]) => `${l} ${((a.shares[k] ?? 0) * 100).toFixed(1)}%`).join(", ")}`} style={{ display: "flex", height: 40, border: "1px solid var(--control-line)" }}>
            {SHARE_COLORS.map(([k, , c]) => (
              <div style={{ width: `${(a.shares[k] ?? 0) * 100}%`, background: c }} />
            ))}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 22 }}>
            {SHARE_COLORS.map(([k, l, c]) => (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "flex", gap: 12, alignItems: "center" }}>
                  <span aria-hidden="true" style={{ width: 18, height: 18, background: c }} />
                  {l}
                </span>
                <span class="num">{((a.shares[k] ?? 0) * 100).toFixed(1)}%</span>
              </div>
            ))}
          </div>
          <div style={{ marginTop: "auto" }}>
            <Callout
              title={tone}
              body={`${Math.abs(impact) < 0.05 ? "The secondary 10y is unmoved." : `The secondary 10y ${impact > 0 ? "cheapens" : "richens"} by about ${Math.abs(impact).toFixed(2)}bp.`} Shares mix player and market demand.`}
            />
          </div>
        </section>
      </main>
    </>
  );
}

/** Trading without an auction, and the fund forecast: the market and how many entries are in. */
function Status(p: Props) {
  const { v } = p;
  const sub = v.counts.submissions;
  const n = v.counts.funds || 1;
  const fundPhase = v.room.phase === "forecast";
  const done = fundPhase ? (sub?.fundForecasts ?? 0) : (sub?.allocations ?? 0);
  return (
    <>
      <MonitorHead left={roundLeft(v)} phase={(PHASE_LABEL[v.room.phase] ?? v.room.phase).toUpperCase()} code={v.room.code} timer={timer(p)} />
      <main class="mon-main" style={{ display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)", gap: 48 }}>
        <section style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <p class="mon-kicker">{fundPhase ? "Fund forecasts" : "Trading"}</p>
          <h1 class="title" style={{ fontSize: 44 }}>
            {fundPhase ? "Desk heads: enter the fund's 10y range" : "Set your share of the fund on your phone"}
          </h1>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 24 }}>
            <span style={{ fontSize: 24 }}>
              <span class="num" style={{ fontSize: 56 }}>
                {done}
              </span>{" "}
              of {v.counts.funds} funds in
            </span>
            <div style={{ height: 22, background: "var(--surface-2)", width: "100%" }}>
              <div style={{ width: `${(done / n) * 100}%`, height: 22, background: "var(--accent)" }} />
            </div>
          </div>
          <span style={{ fontSize: 20, color: "var(--muted)", marginTop: "auto" }}>
            {fundPhase ? "Forecasts score on width plus any miss: a tight range that holds wins." : "The last saved draft counts at lock. A fund with no entry keeps its current positions."}
          </span>
        </section>
        <aside>
          <MarketPanel v={v} />
        </aside>
      </main>
    </>
  );
}

/** Debrief (Monitor_Resolve mockup): the curve move, how the room was positioned, and what broke. */
function Resolve(p: Props) {
  const { v } = p;
  const r = v.lastRound;
  if (!r) return <Status {...p} />;
  const total = (o: Record<string, number>) => Object.values(o).reduce((s, x) => s + x, 0) || 1;
  const d = r.room.duration;
  const e = r.room.equity;
  const dt = total(d);
  const et = total(e);
  const blowUps = r.penalties.blowUps;
  const nextBoard = v.room.leaderboardRounds.includes(r.round);
  return (
    <>
      <MonitorHead left={roundLeft(v)} phase="DEBRIEF" code={v.room.code} timer={timer(p)} />
      <main style={{ flex: 1, display: "grid", gridTemplateColumns: "minmax(0, 1.6fr) minmax(0, 1fr)", gap: 48, padding: "28px 48px 0", minHeight: 0 }}>
        <section aria-label="Treasury curve" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <h2 class="mon-kicker" style={{ fontSize: 20 }}>
              Treasury curve
            </h2>
            <div style={{ display: "flex", gap: 24, fontSize: 18 }}>
              <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span aria-hidden="true" style={{ width: 28, height: 3, background: "var(--quiet-line)" }} />
                Prior round
              </span>
              <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span aria-hidden="true" style={{ width: 28, height: 4, background: "var(--text)" }} />
                This round
              </span>
            </div>
          </div>
          <CurveChart prior={r.startCurve} now={r.endCurve} />
        </section>
        <section aria-label="Room positioning" style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          <h2 class="mon-kicker" style={{ fontSize: 20 }}>
            How the room was positioned
          </h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <span style={{ fontSize: 20, fontWeight: 600 }}>Duration against benchmark</span>
            <ShareRow label="Longer" share={d.longer / dt} strong={d.longer >= d.neutral && d.longer >= d.shorter} />
            <ShareRow label="Neutral" share={d.neutral / dt} strong={d.neutral > d.longer && d.neutral >= d.shorter} />
            <ShareRow label="Shorter" share={d.shorter / dt} strong={d.shorter > d.longer && d.shorter > d.neutral} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <span style={{ fontSize: 20, fontWeight: 600 }}>Equity against benchmark</span>
            <ShareRow label="Over" share={e.over / et} strong={e.over >= e.neutral && e.over >= e.under} />
            <ShareRow label="Neutral" share={e.neutral / et} strong={e.neutral > e.over && e.neutral >= e.under} />
            <ShareRow label="Under" share={e.under / et} strong={e.under > e.over && e.under > e.neutral} />
          </div>
          <span style={{ fontSize: 16, color: "var(--muted)" }}>Share of human funds. Hidden participants are not included.</span>
        </section>
      </main>
      <footer style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.6fr) minmax(0, 1fr)", gap: 48, padding: "0 48px 32px" }}>
        <Callout mono title={curveMoveLabel(r.startCurve, r.endCurve)} body={r.debrief ?? (nextBoard ? "Leaderboard next." : `Peak VIX ${Math.round(r.peakVix)} during the round.`)} />
        <div class="mon-callout" style={{ borderLeftColor: blowUps > 0 || r.margin.shortfalls > 0 ? "var(--warn)" : "var(--accent)", fontSize: 19 }}>
          {blowUps > 0 && <span style={{ fontWeight: 600, color: "var(--warn)" }}>{blowUps === 1 ? "One fund was liquidated this round." : `${blowUps} funds were liquidated this round.`}</span>}
          <span>
            Margin calls met: {r.margin.met} {r.margin.met === 1 ? "fund" : "funds"}. Shortfalls: {r.margin.shortfalls} {r.margin.shortfalls === 1 ? "fund" : "funds"}.
          </span>
          {r.penalties.drawdownStops > 0 && <span>Drawdown stops: {r.penalties.drawdownStops}.</span>}
        </div>
      </footer>
    </>
  );
}

function penaltyText(x: NonNullable<HV["leaderboard"]>["top"][number]): string {
  const parts: string[] = [];
  if (x.penalties.blowUps) parts.push(`Blow-up −${100 * x.penalties.blowUps}`);
  if (x.penalties.marginShortfalls) parts.push(`margin shortfall −${x.penalties.marginShortfallPoints}`);
  if (x.penalties.drawdownStops) parts.push(`drawdown stop −${20 * x.penalties.drawdownStops}`);
  const s = parts.join(", ");
  return s ? s[0]!.toUpperCase() + s.slice(1) : "none";
}

/** Leaderboard (Monitor_Leaderboard mockup): human funds in market order, with the score parts. */
function Leaderboard(p: Props) {
  const { v } = p;
  const b = v.leaderboard;
  const fin = v.room.phase === "final";
  const after = v.lastRound?.round ?? v.room.round;
  const nextBoard = v.room.leaderboardRounds.find((x) => x > after);
  const rows = b?.top.slice(0, 10) ?? [];
  const maxBin = Math.max(1, ...(b?.histogram.map((h) => h.funds) ?? [1]));
  return (
    <>
      <MonitorHead
        left={fin ? `FINAL · ${v.room.rounds} ROUNDS` : `AFTER ROUND ${after} OF ${v.room.rounds}`}
        phase={fin ? "FINAL STANDINGS" : "LEADERBOARD"}
        code={v.room.code}
        timerLabel={fin ? undefined : nextBoard ? `Next board: after round ${nextBoard}` : "Next board: final reveal"}
      />
      <main style={{ flex: 1, padding: "24px 48px 0", minHeight: 0 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 24 }}>
          <thead>
            <tr style={{ fontSize: 17, color: "var(--muted)", borderBottom: "2px solid var(--line-strong)", height: 48 }}>
              <th scope="col" style={{ textAlign: "left", fontWeight: 400, width: 60 }}>
                #
              </th>
              <th scope="col" style={{ textAlign: "left", fontWeight: 400 }}>
                Fund
              </th>
              <th scope="col" style={{ textAlign: "left", fontWeight: 400 }}>
                Role
              </th>
              <th scope="col" style={{ textAlign: "left", fontWeight: 400 }}>
                Tier
              </th>
              <th scope="col" style={{ textAlign: "right", fontWeight: 400 }}>
                Rounds
              </th>
              <th scope="col" style={{ textAlign: "right", fontWeight: 400 }}>
                Risk-adj.
              </th>
              <th scope="col" style={{ textAlign: "right", fontWeight: 400 }}>
                Forecast
              </th>
              <th scope="col" style={{ textAlign: "left", fontWeight: 400, paddingLeft: 32 }}>
                Penalties
              </th>
              <th scope="col" style={{ textAlign: "right", fontWeight: 600, color: "var(--text)" }}>
                Points
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x, i) => {
              const pen = penaltyText(x);
              return (
                <tr style={{ borderBottom: `${i === rows.length - 1 ? 2 : 1}px solid ${i === rows.length - 1 ? "var(--line-strong)" : "var(--line)"}`, height: 64 }}>
                  <td class="num">{x.rank}</td>
                  <th scope="row" style={{ textAlign: "left", fontWeight: 600 }}>
                    {x.name}
                    {x.solo && <span style={{ fontSize: 16, fontWeight: 400, color: "var(--muted)" }}> solo</span>}
                    {x.relaunched && <span style={{ fontSize: 16, fontWeight: 400, color: "var(--muted)" }}> relaunched</span>}
                  </th>
                  <td>{ROLE_LABEL[x.role]}</td>
                  <td>{TIER_LABEL[x.tier]}</td>
                  <td class="num" style={{ textAlign: "right" }}>
                    {x.roundPoints.toFixed(0)}
                  </td>
                  <td class="num" style={{ textAlign: "right" }}>
                    {x.riskAdjustedPoints.toFixed(0)}
                  </td>
                  <td class="num" style={{ textAlign: "right" }}>
                    {x.forecastPoints.toFixed(0)}
                  </td>
                  <td style={{ paddingLeft: 32, color: pen === "none" ? "var(--muted)" : "var(--warn)" }}>{pen}</td>
                  <td class="num" style={{ textAlign: "right", fontWeight: 600 }}>
                    {x.total.toFixed(0)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </main>
      <footer style={{ padding: "20px 48px 32px", display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 32, fontSize: 18, color: "var(--muted)" }}>
        <span>
          Ranked against the whole market, including participants you cannot see. Order shown among human funds only.{b && b.funds > rows.length ? ` Top ${rows.length} of ${b.funds}; every fund's rank is on its phones.` : ""}
          {fin ? "" : ` Risk-adjusted points are provisional until round ${v.room.rounds}.`}
        </span>
        {b && b.funds > rows.length ? (
          <svg width="220" height="44" viewBox="0 0 220 44" role="img" aria-label="Distribution of fund points">
            {b.histogram.map((h, i) => (
              <rect x={i * 22 + 1} y={44 - (h.funds / maxBin) * 44} width="20" height={(h.funds / maxBin) * 44} fill="var(--muted)" />
            ))}
          </svg>
        ) : (
          <span>{fin ? "Final. Awards follow the facilitator's review." : `Risk-adjusted points are provisional until round ${v.room.rounds}.`}</span>
        )}
      </footer>
    </>
  );
}
