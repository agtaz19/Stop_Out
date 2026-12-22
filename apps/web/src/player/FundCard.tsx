import { CARDS } from "@stop-out/content";
import { CLASS_LABEL, TIER_LABEL, usd } from "../lib/format.ts";
import { Foot, type PV, Section } from "./parts.tsx";

/** The fund card (Phone_FundCard mockup): details, the four mandate sections, and the desk head order. */
export function FundCard({ v, onClose }: { v: PV; onClose: () => void }) {
  const f = v.fund!;
  const c = CARDS[f.role];
  const me = f.members.find((m) => m.playerId === v.me.playerId);
  const hasRepo = f.role === "macro" || f.role === "pension";
  const size = f.members.length;
  return (
    <main class="phone">
      <header class="phone-head" style={{ gap: 4 }}>
        <span class="phase">FUND CARD</span>
        <h1 class="title" style={{ fontSize: 22 }}>
          {f.name} · {c.title}
        </h1>
        <span class="muted" style={{ fontSize: 12 }}>
          {f.solo ? "Solo" : `Team of ${size}`} · assigned when registration closed
        </span>
      </header>
      <Section label="Fund details">
        <div class="stats two">
          <div>
            <span>Fund size</span>
            <span class="v">
              {usd(f.capital, { dp: 0 })} · {TIER_LABEL[f.tier]}
            </span>
          </div>
          <div>
            <span>Your share</span>
            <span class="v">{me ? usd(me.capital) : "n/a"}</span>
          </div>
          <div>
            <span>Repo spread</span>
            <span class="v">{hasRepo ? `bills +${f.repoSpreadBp}bp` : "No repo"}</span>
          </div>
          <div>
            <span>Auction access</span>
            <span class="v" style={{ fontSize: 13, fontFamily: "var(--font-text)" }}>
              {f.tier === "large"
                ? `Competitive (${CLASS_LABEL[f.auctionClass].toLowerCase()}); dealer obligation`
                : `Competitive (${CLASS_LABEL[f.auctionClass].toLowerCase()}) or non-competitive ≤ ${usd(f.nonCompetitiveMax, { dp: 0 })}`}
            </span>
          </div>
        </div>
      </Section>
      {(
        [
          ["Your job", c.job],
          ["How you are judged", c.judged],
          ["Limits and rules", c.limits],
          ["What usually goes wrong", c.wrong],
        ] as const
      ).map(([t, body]) =>
        t === "What usually goes wrong" ? (
          <section class="phone-section" aria-label={t}>
            <div class="wrong-box">
              <h2>{t}</h2>
              <p style={{ margin: 0, fontSize: 14, lineHeight: 1.45 }}>{body}</p>
            </div>
          </section>
        ) : (
          <Section title={t}>
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.45 }}>{body}</p>
          </Section>
        ),
      )}
      <Section title="Desk head order">
        <span class="muted" style={{ fontSize: 12 }}>
          The desk head enters the fund's bids, capital moves and forecast. Drawdown stop at −{(f.drawdownLimit * 100).toFixed(0)}% from peak.
        </span>
        {f.deskOrder.map((d) => (
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, padding: "4px 0", borderBottom: "1px solid var(--line)" }}>
            <span style={d.playerId === v.me.playerId ? { fontWeight: 600 } : undefined}>{d.playerId === v.me.playerId ? "You" : d.name}</span>
            <span class="num muted">{d.rounds.map((r) => `R${r}`).join(", ")}</span>
          </div>
        ))}
      </Section>
      <Foot note="This card stays one tap away all game: tap the fund line at the top.">
        <button class="btn-primary" type="button" onClick={onClose}>
          Got it
        </button>
      </Foot>
    </main>
  );
}
