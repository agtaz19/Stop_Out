import type { PlayerView } from "@stop-out/server/protocol";
import { type ComponentChildren, createContext } from "preact";
import { useContext } from "preact/hooks";
import { clock, PHASE_LABEL, ROLE_LABEL, TIER_LABEL, usd } from "../lib/format.ts";
import { remainingMs, useNow } from "../lib/time.ts";

export type PV = PlayerView;
export type Fund = NonNullable<PV["fund"]>;

/**
 * Whether the phase's bell has rung on this phone. Entries stop here; the
 * server still takes for a second after the bell anything already in flight.
 */
export function useClosed(v: PV, offsetMs: number): boolean {
  const now = useNow();
  return v.room.pausedRemainingMs === null && v.room.endsAt !== null && remainingMs(v.room, now, offsetMs) === 0;
}

/** Opens the fund card; the fund line in every header is its button. */
export const OpenCard = createContext<(() => void) | null>(null);

/** The phone header: round, phase and timer; fund line; stress line when VIX is high (Phone mockups). */
export function PhoneHead({ v, offsetMs, phase, children }: { v: PV; offsetMs: number; phase?: string; children?: ComponentChildren }) {
  const now = useNow();
  const left = remainingMs(v.room, now, offsetMs);
  const f = v.fund;
  const me = f?.members.find((m) => m.playerId === v.me.playerId);
  const stress = v.market?.stress ?? 1;
  const paused = v.room.pausedRemainingMs !== null;
  const closed = useClosed(v, offsetMs);
  const openCard = useContext(OpenCard);
  const label = phase ?? PHASE_LABEL[v.room.phase] ?? v.room.phase;
  // Changes only at a phase change, pause, or the bell, so a screen reader announces those and not the ticking timer.
  const status = `${v.room.round > 0 ? `Round ${v.room.round} of ${v.room.rounds}, ` : ""}${label}${paused ? ", paused" : closed ? ", closed" : ""}`;
  return (
    <header class="phone-head">
      <span class="sr-only" aria-live="polite">
        {status}
      </span>
      <div class="row">
        <div style={{ display: "flex", gap: 10, alignItems: "baseline" }}>
          {v.room.round > 0 && <span class="round">R{v.room.round}/{v.room.rounds}</span>}
          <span class="phase">{(phase ?? PHASE_LABEL[v.room.phase] ?? v.room.phase).toUpperCase()}</span>
        </div>
        {left !== null && (
          <span class="timer" role="timer" style={paused ? { color: "var(--muted)" } : undefined}>
            <span class="sr-only">{paused ? "Timer paused at " : "Time left "}</span>
            {clock(left)}
          </span>
        )}
      </div>
      {f && (
        <div class="meta">
          <button type="button" class="linkish" onClick={openCard ?? undefined} aria-label="Open fund card" disabled={!openCard}>
            {f.name} · {ROLE_LABEL[f.role]} · {TIER_LABEL[f.tier]} {usd(f.capital, { dp: 0 })}
          </button>
          {me && <span class="num">Your share {usd(me.capital)}</span>}
        </div>
      )}
      {stress > 1.05 && v.market && (
        <div style={{ fontSize: 12, color: "var(--warn)", fontWeight: 500 }}>
          Stress ×{stress.toFixed(1)} (VIX {Math.round(v.market.vix)}): costs and stress shocks are scaled up
        </div>
      )}
      {paused && <div style={{ fontSize: 12, color: "var(--muted)" }}>Paused by the facilitator.</div>}
      {f && v.me.missedRounds > 0 && <MissedNote missed={v.me.missedRounds} team={f.members.length > 1} emptied={me?.capital === 0} />}
      {children}
    </header>
  );
}

/** The dropout rule, shown once a player has let a round pass with no entry (spec: Dropouts and late joins). */
function MissedNote({ missed, team, emptied }: { missed: number; team: boolean; emptied: boolean }) {
  const text =
    missed >= 2
      ? team
        ? emptied
          ? "You missed two rounds in a row, so your capital went to the desk head. Make an entry to rejoin; the desk head can move capital back."
          : "You missed two rounds in a row. Make an entry this round to stay in."
        : "Your fund missed two rounds in a row: it stays ranked but is no longer eligible for awards."
      : team
        ? "You made no entry last round. Miss two in a row and your capital goes to the desk head."
        : "You made no entry last round. Miss two in a row and your fund loses award eligibility.";
  return (
    <div role="status" style={{ fontSize: 12, color: "var(--warn)" }}>
      {text}
    </div>
  );
}

export function Section({ title, aside, children, label }: { title?: string; aside?: ComponentChildren; children: ComponentChildren; label?: string }) {
  return (
    <section class="phone-section" aria-label={label ?? title}>
      {title && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <h2>{title}</h2>
          {aside && <span style={{ fontSize: 11, color: "var(--muted)" }}>{aside}</span>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Foot({ children, note }: { children?: ComponentChildren; note?: ComponentChildren }) {
  return (
    <footer class="phone-foot">
      {children}
      {note && <span class="note">{note}</span>}
    </footer>
  );
}

export function Stat({ label, value, tone }: { label: string; value: ComponentChildren; tone?: "warn" | "good" | undefined }) {
  return (
    <div>
      <span>{label}</span>
      <span class={`v${tone ? ` ${tone}` : ""}`}>{value}</span>
    </div>
  );
}

/** A labeled bar for a used share of a limit; orange past 90%. */
export function LimitBar({ label, value, share, note }: { label: string; value: string; share: number; note?: ComponentChildren | undefined }) {
  const s = Math.max(0, Math.min(1, share));
  return (
    <div class="check">
      <div class="row">
        <span>{label}</span>
        <span class="num">{value}</span>
      </div>
      <div class={`bar${share > 0.9 ? " is-warn" : ""}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s * 100)} aria-label={label}>
        <div style={{ width: `${s * 100}%` }} />
      </div>
      {note && <span style={{ fontSize: 11, color: "var(--muted)" }}>{note}</span>}
    </div>
  );
}

export function EventCard({ title, body, warn }: { title: string; body?: ComponentChildren | undefined; warn?: boolean | undefined }) {
  return (
    <div class={`eventcard${warn ? " is-warn" : ""}`}>
      <b>{title}</b>
      {body && <span>{body}</span>}
    </div>
  );
}

/** Desk head line for screens where only the desk head acts. */
export function DeskHeadNote({ f, action }: { f: Fund; action: string }) {
  if (f.iAmDeskHead) return <span style={{ fontSize: 13, color: "var(--accent)", fontWeight: 500 }}>You are desk head this round.</span>;
  return <span style={{ fontSize: 13, color: "var(--muted)" }}>{f.deskHead ? `${f.deskHead.name} is desk head and ${action}.` : `The desk head ${action}.`}</span>;
}

/** A status line under a submit button: saved, error, or nothing. */
export function SendStatus({ state }: { state: { kind: "idle" } | { kind: "busy" } | { kind: "ok"; at: number; text?: string } | { kind: "error"; error: string } }) {
  if (state.kind === "busy") return <span class="note">Sending…</span>;
  if (state.kind === "ok") return <span class="note">{state.text ?? "Saved"} {new Date(state.at).toLocaleTimeString("en-US", { hour12: false })}.</span>;
  if (state.kind === "error") return <span class="note" role="alert" style={{ color: "var(--warn)" }}>{state.error}</span>;
  return null;
}
export type SendState = Parameters<typeof SendStatus>[0]["state"];

/** A percent input that edits a decimal (4.25 shown for 0.0425). */
export function PercentField({ value, onChange, label, dp = 2, invalid }: { value: number | null; onChange: (x: number | null) => void; label: string; dp?: number; invalid?: boolean }) {
  return (
    <input
      class="field"
      aria-label={label}
      aria-invalid={invalid ? "true" : "false"}
      inputMode="decimal"
      placeholder={label}
      value={value === null ? "" : (value * 100).toFixed(dp)}
      onChange={(e) => {
        const t = e.currentTarget.value.trim();
        const x = Number(t);
        onChange(t === "" || !Number.isFinite(x) ? null : x / 100);
      }}
    />
  );
}
