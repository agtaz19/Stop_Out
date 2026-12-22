import { bidTotal, type PlayerAuctionBid, validateAuctionBid } from "@stop-out/engine";
import { useMemo, useState } from "preact/hooks";
import { CLASS_LABEL, usd, usdM } from "../lib/format.ts";
import type { Conn } from "../lib/net.ts";
import { MANDATES } from "../lib/risk.ts";
import { DeskHeadNote, type Fund, Foot, LimitBar, PhoneHead, type PV, Section, type SendState, SendStatus, useClosed } from "./parts.tsx";

type Props = { v: PV; offsetMs: number; send: Conn<PV>["send"] };
type Row = { yield: string; size: string };

/** The fund's holdings, capital-weighted across members, as the server computes them for bid checks. */
export function fundHoldings(f: Fund) {
  const K = f.members.reduce((s, m) => s + m.capital, 0);
  const w = { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 };
  for (const m of f.members) for (const k of Object.keys(w) as (keyof typeof w)[]) w[k] += (m.weights[k] * m.capital) / K;
  return { capital: K, holdings: w };
}

/** Auction (Phone_Auction mockup): the desk head's sealed bids for the 10-year note. */
export function Auction({ v, offsetMs, send }: Props) {
  const f = v.fund!;
  const a = v.market?.auction;
  const prior = v.inputs?.bid ?? null;
  const [mode, setMode] = useState<"competitive" | "noncompetitive">(prior?.mode ?? (f.tier === "large" ? "competitive" : "competitive"));
  const [rows, setRows] = useState<Row[]>(() => {
    const r: Row[] = prior?.mode === "competitive" ? prior.bids.map((b) => ({ yield: (b.yield * 100).toFixed(3), size: String(b.size / 1e6) })) : [];
    while (r.length < 3) r.push({ yield: "", size: "" });
    return r;
  });
  const [ncSize, setNcSize] = useState(prior?.mode === "noncompetitive" ? String(prior.size / 1e6) : "");
  const [state, setState] = useState<SendState>(prior ? { kind: "ok", at: Date.now(), text: "Bids submitted" } : { kind: "idle" });
  const closed = useClosed(v, offsetMs);

  const bid: PlayerAuctionBid | null = useMemo(() => {
    if (mode === "noncompetitive") {
      const size = Number(ncSize) * 1e6;
      return ncSize.trim() && Number.isFinite(size) ? { fundId: f.fundId, mode, size } : null;
    }
    const bids = rows
      .filter((r) => r.yield.trim() || r.size.trim())
      .map((r) => ({ yield: Math.round(Number(r.yield) * 1000) / 1e5, size: Number(r.size) * 1e6 }));
    return bids.length && bids.every((b) => Number.isFinite(b.yield) && Number.isFinite(b.size)) ? { fundId: f.fundId, mode, bids } : null;
  }, [mode, rows, ncSize]);

  if (!a || !v.market) {
    return (
      <main class="phone">
        <PhoneHead v={v} offsetMs={offsetMs} />
        <Foot note="No auction this round." />
      </main>
    );
  }
  const { capital, holdings } = fundHoldings(f);
  const ctx = { role: f.role, tier: f.tier, capital, holdings, curve: v.market.curve, whenIssued: a.whenIssued, offering: a.offering, largeFunds: a.largeFunds };
  const check = bid ? validateAuctionBid(bid, ctx, a.rules) : null;
  const total = bid ? bidTotal(bid) : 0;
  const bondsMax = MANDATES[f.role].bondsMax;
  const bondsNow = holdings.w2 + holdings.w10 + holdings.w30;
  const bondsIfFilled = bondsNow + total / capital;
  const submit = async () => {
    if (!bid || !check?.ok) return;
    setState({ kind: "busy" });
    const r = await send("bid", { bid });
    setState(r.ok ? { kind: "ok", at: Date.now(), text: "Bids submitted" } : { kind: "error", error: r.error });
  };
  const head = f.iAmDeskHead;
  const ncAllowed = f.tier !== "large";

  return (
    <main class="phone">
      <PhoneHead v={v} offsetMs={offsetMs} />
      <Section label="Offering">
        <span style={{ fontSize: 13 }}>10-year note · {head ? `desk head submits for ${f.name}` : <DeskHeadNote f={f} action="submits the fund's bids" />}</span>
        <div class="stats">
          <div>
            <span>Offered</span>
            <span class="v">{usdM(a.offering)}</span>
          </div>
          <div>
            <span>When-issued</span>
            <span class="v">{(a.whenIssued * 100).toFixed(3)}%</span>
          </div>
          <div>
            <span>Your class</span>
            <span class="v" style={{ fontFamily: "var(--font-text)" }}>
              {CLASS_LABEL[f.auctionClass]}
            </span>
          </div>
        </div>
      </Section>
      {head ? (
        <>
          <Section label="Bid type">
            <div class="seg" role="group" aria-label="Bid type">
              <button type="button" aria-pressed={mode === "competitive" ? "true" : "false"} onClick={() => setMode("competitive")}>
                Competitive
              </button>
              <button type="button" aria-pressed={mode === "noncompetitive" ? "true" : "false"} disabled={!ncAllowed} onClick={() => setMode("noncompetitive")}>
                Non-competitive
              </button>
            </div>
            <span class="muted" style={{ fontSize: 11 }}>
              {ncAllowed
                ? `One type per auction, never both. Non-competitive: size only, up to ${usd(f.nonCompetitiveMax, { dp: 0 })}, filled in full at the stop-out.`
                : `Large funds bid competitively and carry a dealer obligation: bid near when-issued (within ${a.rules.dealerObligationBp}bp).`}
            </span>
          </Section>
          {mode === "competitive" ? (
            <Section label="Competitive bids">
              <div style={{ display: "grid", gridTemplateColumns: "20px 1fr 1fr", gap: 8, fontSize: 11, color: "var(--muted)" }}>
                <span />
                <span>Yield (%)</span>
                <span>Size ($M)</span>
              </div>
              {rows.map((r, i) => (
                <div style={{ display: "grid", gridTemplateColumns: "20px 1fr 1fr", gap: 8, alignItems: "center" }}>
                  <span class="num muted">{i + 1}</span>
                  <input class="field" inputMode="decimal" aria-label={`Bid ${i + 1} yield`} placeholder={`Bid ${i + 1} yield`} value={r.yield} onInput={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, yield: e.currentTarget.value } : x)))} />
                  <input class="field" inputMode="decimal" aria-label={`Bid ${i + 1} size`} placeholder={`Bid ${i + 1} size`} value={r.size} onInput={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, size: e.currentTarget.value } : x)))} />
                </div>
              ))}
            </Section>
          ) : (
            <Section label="Non-competitive bid">
              <label class="stack">
                Size ($M)
                <input class="field" inputMode="decimal" value={ncSize} onInput={(e) => setNcSize(e.currentTarget.value)} />
              </label>
            </Section>
          )}
          <Section label="Checks">
            <LimitBar
              label="Bonds if every bid fills"
              value={`${Math.round(bondsIfFilled * 100)}% / ${Math.round(bondsMax * 100)}%`}
              share={bondsIfFilled / bondsMax}
              note={bondsIfFilled / bondsMax > 0.9 && bondsIfFilled <= bondsMax + 1e-9 ? "Close to the limit. A full fill leaves little room to trade this round." : undefined}
            />
            {check && !check.ok && (
              <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12, color: "var(--warn)" }} role="alert">
                {check.violations.map((x) => (
                  <li>{x}</li>
                ))}
              </ul>
            )}
            <span class="muted" style={{ fontSize: 11 }}>
              Everyone filled pays the stop-out yield. Bidding a lower yield makes a fill more likely; it does not change the price you pay.
            </span>
          </Section>
          <Foot note="Bids are sealed. Results appear before trading opens.">
            <button class="btn-primary" type="button" disabled={closed || !check?.ok || state.kind === "busy"} onClick={submit}>
              Submit bids{total > 0 ? ` · ${usd(total)}` : ""}
            </button>
            <SendStatus state={state} />
          </Foot>
        </>
      ) : (
        <Foot note="Results appear before trading opens. Your share of any fill comes from the desk head.">
          {prior ? <span style={{ fontSize: 13, color: "var(--accent)" }}>Your fund's bids are in: {usd(bidTotal(prior))}.</span> : <span class="muted" style={{ fontSize: 13 }}>No bids from your fund yet.</span>}
        </Foot>
      )}
    </main>
  );
}
