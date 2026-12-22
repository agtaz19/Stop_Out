import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { usd, yieldPct } from "../lib/format.ts";
import type { Conn } from "../lib/net.ts";
import { appliedWeights, checkAllocation, dv01Usd, estimatedTradingCost, holdsText, INSTRUMENTS, MANDATES, pooledMargin, REPO_HAIRCUT, type SleeveWeights, STEP } from "../lib/risk.ts";
import { remainingMs } from "../lib/time.ts";
import { type Fund, Foot, LimitBar, PhoneHead, type PV, Section, type SendState, SendStatus, Stat, useClosed } from "./parts.tsx";

type Props = { v: PV; offsetMs: number; send: Conn<PV>["send"] };
type Key = keyof SleeveWeights;

const LABEL: Record<Key, string> = { w2: "2y Treasury", w10: "10y Treasury", w30: "30y Treasury", equityFutures: "S&P 500 futures", steepener: "2s10s steepener" };
const ROLE_PLURAL = { macro: "macro funds", bank: "banks", pension: "pensions", balanced: "balanced funds" } as const;
const AUTOSAVE_MS = 1200;
/** A draft changed this close to the bell is sent at once, so it lands before the lock. */
const LAST_CALL_MS = 300;

const round = (x: number) => Math.round(x * 1e4) / 1e4;

/** Trading (Main mockup): the player's own share, with the engine's limit and margin checks live. */
export function Trading({ v, offsetMs, send }: Props) {
  const f = v.fund!;
  const m = v.market!;
  const me = f.members.find((x) => x.playerId === v.me.playerId)!;
  const mandate = MANDATES[f.role];
  const [w, setW] = useState<SleeveWeights>(() => me.draft ?? me.weights);
  const [state, setState] = useState<SendState>(me.draft ? { kind: "ok", at: Date.now(), text: "Draft saved" } : { kind: "idle" });
  const sent = useRef<string>(JSON.stringify(me.draft ?? null));

  const check = useMemo(() => checkAllocation(f.role, w, me.capital, m.curve, m.stress), [w, me.capital]);
  const applied = appliedWeights(w, me.halfCapital);
  const pool = useMemo(
    () =>
      pooledMargin(
        f.members.map((x) => ({ capital: x.capital, weights: appliedWeights(x.playerId === me.playerId ? w : (x.draft ?? x.weights), x.halfCapital) })),
        m.curve,
        m.stress,
        m.costs,
      ),
    [w, f.members],
  );
  // The server checks each member's own share at submission (default haircuts); the fund pools margin at the lock.
  const mine = useMemo(() => pooledMargin([{ capital: me.capital, weights: w }], m.curve, m.stress, { ...m.costs, repoHaircut: REPO_HAIRCUT }), [w, me.capital]);
  const cost = estimatedTradingCost(me.weights, applied, me.capital, m.stress, m.costs);
  const bonds = w.w2 + w.w10 + w.w30;
  const drawdown = me.activeIndex / me.activePeak - 1;
  const award = v.auction?.myAward ?? 0;
  const closed = useClosed(v, offsetMs);

  // Autosave: a valid draft is sent shortly after the last change; the last saved draft counts at lock.
  const save = async (weights: SleeveWeights, text: string) => {
    const key = JSON.stringify(weights);
    setState({ kind: "busy" });
    const r = await send("allocation", { weights });
    if (r.ok) {
      sent.current = key;
      setState({ kind: "ok", at: Date.now(), text });
    } else setState({ kind: "error", error: r.error });
  };
  useEffect(() => {
    if (closed || !check.ok || JSON.stringify(w) === sent.current) return;
    const left = remainingMs(v.room, Date.now(), offsetMs);
    const wait = left === null ? AUTOSAVE_MS : Math.max(0, Math.min(AUTOSAVE_MS, left - LAST_CALL_MS));
    const t = setTimeout(() => save(w, "Draft saved"), wait);
    return () => clearTimeout(t);
  }, [w, check.ok, closed]);

  const allowed = (k: Key) => (k === "steepener" ? mandate.steepener : k === "equityFutures" ? mandate.equityRange[0] !== 0 || mandate.equityRange[1] !== 0 : true);
  const bump = (k: Key, sign: 1 | -1) => setW({ ...w, [k]: round(w[k] + sign * STEP[k]) });
  const type = (k: Key, text: string) => {
    const x = Number(text.replace("%", "").replace("\u2212", "-"));
    if (Number.isFinite(x)) setW({ ...w, [k]: round(x / 100) });
  };
  const note = (k: Key): string => {
    if (!allowed(k)) return `Not allowed for ${ROLE_PLURAL[f.role]}`;
    if (k === "w2") return "Counts toward buffer";
    if (k === "w10" || k === "w30") {
      const d = dv01Usd(m.curve, k, applied[k] * me.capital);
      return `DV01 $${(Math.abs(d) / 1e3).toFixed(1)}k${k === "w10" && award > 0 ? ` · incl. ${usd(award)} from auction` : ""}`;
    }
    if (k === "equityFutures") return "Initial margin 8%";
    return "Long 2y, short 10y, DV01-matched";
  };
  const cash = 1 - bonds;

  return (
    <main class="phone">
      <PhoneHead v={v} offsetMs={offsetMs} />
      {me.halfCapital && <div class="banner is-warn">Drawdown stop: your positions run at half size this round.</div>}
      {v.auction && <AuctionStrip v={v} f={f} send={send} />}
      <section aria-label="Weights" style={{ padding: "4px 20px 0", display: "flex", flexDirection: "column" }}>
        <div class="wrow" style={{ minHeight: 48 }}>
          <div class="name">
            <b>Cash</b>
            <small>{cash < 0 ? `Residual · repo at bills +${f.repoSpreadBp}bp` : "Residual · earns bills"}</small>
          </div>
          <span class="num" style={{ fontSize: 15, textAlign: "center", color: cash < 0 ? "var(--warn)" : undefined }}>
            {cash < 0 ? "\u2212" : ""}
            {Math.round(Math.abs(cash) * 100)}%
          </span>
          <span class="usd">{usd(cash * me.capital)}</span>
        </div>
        {INSTRUMENTS.map((k, i) => (
          <div class="wrow" style={i === INSTRUMENTS.length - 1 ? { borderBottomColor: "var(--line-strong)" } : undefined}>
            <div class="name">
              <b>{LABEL[k]}</b>
              <small>{note(k)}</small>
            </div>
            {allowed(k) ? (
              <div class="ctl">
                <button class="btn-step" type="button" aria-label={`Decrease ${LABEL[k]}`} disabled={closed} onClick={() => bump(k, -1)}>
                  −
                </button>
                <input
                  class="w num"
                  style={{ background: "none", border: "none", padding: 0 }}
                  aria-label={`${LABEL[k]} weight, percent`}
                  inputMode="decimal"
                  disabled={closed}
                  value={`${w[k] < 0 ? "\u2212" : ""}${Math.round(Math.abs(w[k]) * 100)}%`}
                  onChange={(e) => type(k, e.currentTarget.value)}
                />
                <button class="btn-step" type="button" aria-label={`Increase ${LABEL[k]}`} disabled={closed} onClick={() => bump(k, 1)}>
                  +
                </button>
              </div>
            ) : (
              <span class="num muted" style={{ fontSize: 15, textAlign: "center" }}>
                —
              </span>
            )}
            <span class="usd">{allowed(k) ? usd(w[k] * me.capital) : "n/a"}</span>
          </div>
        ))}
      </section>
      <section aria-label="Risk checks" style={{ padding: "12px 20px 0", display: "flex", flexDirection: "column", gap: 10 }}>
        <LimitBar label="Bonds vs. limit" value={`${Math.round(bonds * 100)}% / ${Math.round(mandate.bondsMax * 100)}%`} share={bonds / mandate.bondsMax} />
        <LimitBar
          label="Margin (your share)"
          value={`need ${usd(mine.need)} · buffer ${usd(mine.liquid)}`}
          share={mine.liquid > 0 ? mine.need / mine.liquid : mine.need > 0 ? 1 : 0}
          note={
            mine.buffer < 0
              ? "Not enough cash or unborrowed 2y notes to post margin on your share."
              : `Your share covers yields ${holdsText(mine.holdsBp)} at this VIX. Fund pool after posting: ${usd(pool.buffer)}, ${holdsText(pool.holdsBp)}.`
          }
        />
        <div class="stats">
          <Stat label="Initial margin" value={usd(check.initialMargin)} />
          <Stat label="Drawdown stop" value={`${drawdown < 0 ? "\u2212" : ""}${Math.abs(drawdown * 100).toFixed(1)}% / \u2212${(f.drawdownLimit * 100).toFixed(0)}%`} tone={drawdown < -0.75 * f.drawdownLimit ? "warn" : undefined} />
          <Stat label="Est. trading cost" value={usd(cost)} />
        </div>
        {!check.ok && (
          <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12, color: "var(--warn)" }} role="alert">
            {check.violations.map((x) => (
              <li>{x}</li>
            ))}
          </ul>
        )}
      </section>
      <Foot>
        <button class="btn-primary" type="button" disabled={closed || !check.ok || state.kind === "busy"} onClick={() => save(w, "Submitted")}>
          Submit allocation
        </button>
        {state.kind === "ok" ? (
          <span class="note">
            {state.text} {new Date(state.at).toLocaleTimeString("en-US", { hour12: false })}. The last saved draft counts at lock.
          </span>
        ) : (
          <SendStatus state={state} />
        )}
        {closed && <span class="note">Trading is closed. Your last saved draft counts at the lock.</span>}
        {state.kind === "idle" && <span class="note">Nothing saved yet: with no entry, your current positions carry over.</span>}
      </Foot>
    </main>
  );
}

/** The auction result, and for the desk head, the split of the fund's fill among members. */
function AuctionStrip({ v, f, send }: { v: PV; f: Fund; send: Props["send"] }) {
  const a = v.auction!;
  const [split, setSplit] = useState<Record<string, string>>({});
  const [state, setState] = useState<SendState>({ kind: "idle" });
  const head = f.iAmDeskHead && a.fundAward > 0;
  const assign = async () => {
    const byMember = Object.fromEntries(f.members.map((m) => [m.playerId, Number(split[m.playerId] ?? "0") * 1e6]));
    setState({ kind: "busy" });
    const r = await send("assign", { byMember });
    setState(r.ok ? { kind: "ok", at: Date.now(), text: "Split posted" } : { kind: "error", error: r.error });
  };
  return (
    <section class="phone-section" aria-label="Auction result" style={{ borderBottom: "1px solid var(--line)" }}>
      <span style={{ fontSize: 13 }}>
        Auction stopped at <span class="num">{yieldPct(a.stopOut, 3)}</span>
        {a.tailBp !== null && <span class="muted"> (tail {a.tailBp.toFixed(1)}bp)</span>}.{" "}
        {a.fundAward > 0 ? (
          <>
            Fund filled <span class="num">{usd(a.fundAward)}</span>; yours <span class="num">{usd(a.myAward)}</span>.
          </>
        ) : (
          "Your fund was not filled."
        )}
      </span>
      {head && f.members.length > 1 && (
        <details>
          <summary style={{ fontSize: 13, color: "var(--accent)", cursor: "pointer" }}>Split the fill (default: by share of capital)</summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
            {f.members.map((m) => (
              <label style={{ display: "grid", gridTemplateColumns: "1fr 120px", alignItems: "center", gap: 8, fontSize: 13 }}>
                {m.playerId === v.me.playerId ? "You" : m.name} ($M)
                <input class="field" inputMode="decimal" value={split[m.playerId] ?? ""} placeholder="0" onInput={(e) => setSplit({ ...split, [m.playerId]: e.currentTarget.value })} />
              </label>
            ))}
            <button class="btn" type="button" onClick={assign} disabled={state.kind === "busy"}>
              Post split · must total {usd(a.fundAward)}
            </button>
            <SendStatus state={state} />
          </div>
        </details>
      )}
    </section>
  );
}
