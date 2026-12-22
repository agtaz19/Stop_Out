import type { Seat } from "../lib/identity.ts";
import type { Conn } from "../lib/net.ts";
import { ROLE_LABEL, TIER_LABEL, usd } from "../lib/format.ts";
import { Foot, PhoneHead, type PV, Section } from "./parts.tsx";
import { LobbyRules } from "./RulesSheet.tsx";

type Props = { v: PV; offsetMs: number; send: Conn<PV>["send"]; seat: Seat; onCard: () => void };

/** Before round 1: approval status, team code to share, then the fund once registration closes. */
export function Lobby({ v, offsetMs, seat, onCard, send }: Props) {
  const status = v.me.status;
  const f = v.fund;
  return (
    <main class="phone">
      <PhoneHead v={v} offsetMs={offsetMs} phase="Lobby" />
      <Section title="You">
        <span style={{ fontSize: 18, fontWeight: 600 }}>{v.me.name}</span>
        <span class={status === "rejected" ? "warn" : "muted"} style={{ fontSize: 13 }}>
          {status === "approved" ? "Approved. You are in." : status === "rejected" ? "The facilitator did not approve this entry." : "Waiting for the facilitator to approve your entry."}
        </span>
      </Section>
      {v.me.team && (
        <Section title="Team">
          <span style={{ fontSize: 16, fontWeight: 600 }}>{v.me.team.name}</span>
          <div class="callout" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 13 }} class="muted">
              Teammates join with this code
            </span>
            <span class="num" style={{ fontSize: 24, letterSpacing: 4 }}>
              {v.me.team.joinCode ?? seat.teamCode}
            </span>
          </div>
        </Section>
      )}
      {f ? (
        <Section title="Your fund">
          <span style={{ fontSize: 16, fontWeight: 600 }}>
            {f.name} · {ROLE_LABEL[f.role]}
          </span>
          <span class="muted" style={{ fontSize: 13 }}>
            {TIER_LABEL[f.tier]} fund of {usd(f.capital)}. Read your fund card before round 1.
          </span>
          <button class="btn" type="button" onClick={onCard}>
            Open fund card
          </button>
        </Section>
      ) : (
        <Section title="Next">
          <span class="muted" style={{ fontSize: 13 }}>
            When registration closes, each team or solo player gets a fund: a role (macro, bank, pension, or balanced) and a size. Your card explains the job.
          </span>
        </Section>
      )}
      <LobbyRules v={v} send={send} />
      <Foot note={`Room ${v.room.code}. Keep this page open; it updates on its own.`} />
    </main>
  );
}
