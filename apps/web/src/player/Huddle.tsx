import { useState } from "preact/hooks";
import { usd, yieldPct } from "../lib/format.ts";
import type { Conn } from "../lib/net.ts";
import { DeskHeadNote, type Fund, Foot, PhoneHead, type PV, Section, type SendState, SendStatus, useClosed } from "./parts.tsx";

type Props = { v: PV; offsetMs: number; send: Conn<PV>["send"] };

/** Share of fund capital a desk head may move between members each round (engine: DESK_HEAD_REALLOC_MAX). */
const MOVE_SHARE = 0.2;

/** Huddle (Phone_Huddle mockup): the team's locked forecasts, then the desk head's capital moves. */
export function Huddle({ v, offsetMs, send }: Props) {
  const f = v.fund!;
  const next = v.room.auctionRounds.includes(v.room.round) ? "Auction next: the desk head submits the fund's bids." : "Trading next: everyone sets their own share.";
  return (
    <main class="phone">
      <PhoneHead v={v} offsetMs={offsetMs}>
        <DeskHeadNote f={f} action="moves capital and makes the fund's calls" />
      </PhoneHead>
      <ForecastBars v={v} />
      {f.role === "bank" && <BankTag v={v} send={send} />}
      {f.members.length > 1 ? <MoveCapital v={v} f={f} send={send} next={next} offsetMs={offsetMs} /> : <Foot note={next} />}
    </main>
  );
}

function ForecastBars({ v }: { v: PV }) {
  const rows = v.inputs?.teamForecasts ?? [];
  const median = v.inputs?.teamMedian ?? null;
  const now = v.market?.curve["10y"] ?? null;
  if (!rows.length) {
    return (
      <Section title="Locked 10y forecasts" aside="Whole team sees these">
        <span class="muted" style={{ fontSize: 13 }}>
          No one on the team locked a forecast this round.
        </span>
      </Section>
    );
  }
  const all = rows.flatMap((r) => [r.lower, r.upper]).concat(now === null ? [] : [now]);
  const pad = 0.0005;
  const lo = Math.min(...all) - pad;
  const hi = Math.max(...all) + pad;
  const x = (y: number) => `${((y - lo) / (hi - lo)) * 100}%`;
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
  const Bar = ({ name, r, strong }: { name: string; r: { lower: number; upper: number }; strong?: boolean }) => (
    <div style={{ display: "grid", gridTemplateColumns: "76px 1fr", alignItems: "center", gap: 8, minHeight: 26 }}>
      <span style={{ fontSize: 12, fontWeight: strong ? 600 : 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
      <div style={{ position: "relative", height: strong ? 10 : 8, background: "var(--surface-2)" }} aria-label={`${name}: ${yieldPct(r.lower)} to ${yieldPct(r.upper)}`} role="img">
        <div style={{ position: "absolute", left: x(r.lower), width: `calc(${x(r.upper)} - ${x(r.lower)})`, top: 0, bottom: 0, background: strong ? "var(--text)" : "var(--accent)" }} />
        {now !== null && <div style={{ position: "absolute", left: x(now), top: -3, bottom: -3, width: 1, background: "var(--muted)" }} />}
      </div>
    </div>
  );
  return (
    <Section title="Locked 10y forecasts" aside="Whole team sees these">
      <div style={{ display: "grid", gridTemplateColumns: "76px 1fr", gap: 8 }}>
        <span />
        <div style={{ position: "relative", height: 14, fontSize: 10, color: "var(--muted)" }} class="num">
          {ticks.map((t, i) => (
            <span style={{ position: "absolute", left: x(t), transform: i === 0 ? "none" : i === 4 ? "translateX(-100%)" : "translateX(-50%)" }}>{(t * 100).toFixed(2)}</span>
          ))}
        </div>
      </div>
      {rows.map((r) => (
        <Bar name={r.name === v.me.name ? "You" : r.name} r={r} />
      ))}
      {median && <Bar name="Median" r={median} strong />}
      {median && (
        <span class="muted" style={{ fontSize: 12 }}>
          Median range{" "}
          <span class="num">
            {yieldPct(median.lower)} to {yieldPct(median.upper)}
          </span>
          {now !== null && (
            <>
              ; now <span class="num">{yieldPct(now)}</span>
            </>
          )}
        </span>
      )}
    </Section>
  );
}

function niceStep(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x));
  const m = x / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2.5 : m < 7.5 ? 5 : 10) * p;
}

/** Turn net changes per member into from/to moves, largest first. */
export function movesFromDeltas(deltas: Record<string, number>): { from: string; to: string; amount: number }[] {
  const give = Object.entries(deltas).filter(([, d]) => d < 0).map(([id, d]) => ({ id, left: -d })).sort((a, b) => b.left - a.left);
  const take = Object.entries(deltas).filter(([, d]) => d > 0).map(([id, d]) => ({ id, left: d })).sort((a, b) => b.left - a.left);
  const moves: { from: string; to: string; amount: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < give.length && j < take.length) {
    const g = give[i]!;
    const t = take[j]!;
    const amount = Math.min(g.left, t.left);
    if (amount > 0.5) moves.push({ from: g.id, to: t.id, amount });
    g.left -= amount;
    t.left -= amount;
    if (g.left <= 0.5) i += 1;
    if (t.left <= 0.5) j += 1;
  }
  return moves;
}

function MoveCapital({ v, f, send, next, offsetMs }: { v: PV; f: Fund; send: Props["send"]; next: string; offsetMs: number }) {
  const closed = useClosed(v, offsetMs);
  const [deltas, setDeltas] = useState<Record<string, number>>({});
  const [state, setState] = useState<SendState>({ kind: "idle" });
  const allowed = MOVE_SHARE * f.capital;
  const step = niceStep(f.capital / 80);
  const pending = Object.values(deltas).reduce((s, d) => s + Math.max(0, d), 0);
  const net = Object.values(deltas).reduce((s, d) => s + d, 0);
  const used = f.movedThisRound + pending;
  const head = f.iAmDeskHead;
  const bump = (id: string, sign: 1 | -1) => {
    const m = f.members.find((x) => x.playerId === id)!;
    const d = (deltas[id] ?? 0) + sign * step;
    if (m.capital + d < 0) return;
    setDeltas({ ...deltas, [id]: Math.abs(d) < 1 ? 0 : d });
  };
  const confirm = async () => {
    const moves = movesFromDeltas(deltas);
    if (!moves.length) return;
    setState({ kind: "busy" });
    const r = await send("moveCapital", { moves });
    if (r.ok) {
      setDeltas({});
      setState({ kind: "ok", at: Date.now(), text: "Moves posted" });
    } else setState({ kind: "error", error: r.error });
  };
  return (
    <>
      <Section title="Move capital" aside={`${usd(used)} of ${usd(allowed)} allowed`}>
        {f.members.map((m) => {
          const d = deltas[m.playerId] ?? 0;
          return (
            <div style={{ display: "grid", gridTemplateColumns: "1fr auto auto", alignItems: "center", gap: 8, minHeight: 48, borderBottom: "1px solid var(--line)" }}>
              <span style={{ fontSize: 14 }}>
                {m.playerId === v.me.playerId ? "You" : m.name}{" "}
                {d !== 0 && (
                  <span class="num" style={{ fontSize: 12, color: d > 0 ? "var(--accent)" : "var(--warn)" }}>
                    {d > 0 ? "+" : "\u2212"}
                    {(Math.abs(d) / 1e6).toFixed(1)}
                  </span>
                )}
              </span>
              <span class="num" style={{ fontSize: 13 }}>
                {usd(m.capital + d)}
              </span>
              {head && (
                <span style={{ display: "flex", gap: 4 }}>
                  <button class="btn-step" type="button" aria-label={`Take ${usd(step)} from ${m.name}`} onClick={() => bump(m.playerId, -1)}>
                    −
                  </button>
                  <button class="btn-step" type="button" aria-label={`Give ${usd(step)} to ${m.name}`} onClick={() => bump(m.playerId, 1)}>
                    +
                  </button>
                </span>
              )}
            </div>
          );
        })}
        {head && Math.abs(net) > 1 && (
          <span role="status" style={{ fontSize: 12, color: "var(--warn)" }}>
            Moves must net to zero: {net > 0 ? "take" : "give"} {usd(Math.abs(net))} {net > 0 ? "from" : "to"} someone.
          </span>
        )}
        {head && used > allowed + 1 && (
          <span role="status" style={{ fontSize: 12, color: "var(--warn)" }}>
            Over this round's limit of {usd(allowed)}.
          </span>
        )}
      </Section>
      <Foot note={next}>
        {head && (
          <>
            <button class="btn-primary" type="button" disabled={closed || pending === 0 || Math.abs(net) > 1 || used > allowed + 1 || state.kind === "busy"} onClick={confirm}>
              Confirm moves
            </button>
            <SendStatus state={state} />
          </>
        )}
      </Foot>
    </>
  );
}

function BankTag({ v, send }: { v: PV; send: Props["send"] }) {
  const f = v.fund!;
  const [state, setState] = useState<SendState>({ kind: "idle" });
  const tag = f.bankTag ?? "afs";
  const set = async (t: "afs" | "htm") => {
    setState({ kind: "busy" });
    const r = await send("tagBank", { tag: t });
    setState(r.ok ? { kind: "ok", at: Date.now(), text: "Tag saved" } : { kind: "error", error: r.error });
  };
  return (
    <Section title="This round's purchases">
      <div class="seg" role="group" aria-label="Accounting tag">
        <button type="button" aria-pressed={tag === "afs" ? "true" : "false"} disabled={!f.iAmDeskHead} onClick={() => set("afs")}>
          Available for sale
        </button>
        <button type="button" aria-pressed={tag === "htm" ? "true" : "false"} disabled={!f.iAmDeskHead} onClick={() => set("htm")}>
          Held to maturity
        </button>
      </div>
      <span class="muted" style={{ fontSize: 12 }}>
        Available for sale: price losses count at once. Held to maturity: losses stay off the score, but hidden losses make a deposit run more likely.
      </span>
      <SendStatus state={state} />
    </Section>
  );
}
