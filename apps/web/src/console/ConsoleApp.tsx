import type { FacilitatorView } from "@stop-out/server/protocol";
import { useState } from "preact/hooks";
import { clock, PHASE_LABEL, ROLE_LABEL, TIER_LABEL } from "../lib/format.ts";
import { takeKey } from "../lib/identity.ts";
import { type Ack, type Conn, useRoom } from "../lib/net.ts";
import { remainingMs, useNow } from "../lib/time.ts";

type FV = FacilitatorView;
type Send = Conn<FV>["send"];
type Props = { v: FV; send: Send; code: string; fkey: string };

const FORMAT = { in_person: "In person", remote: "Remote", hybrid: "Hybrid" } as Record<string, string>;

/** Facilitator console (Console mockup). Opened from the plan editor with the facilitator key in the link. */
export default function ConsoleApp({ code }: { code: string }) {
  const fkey = takeKey("facilitator", code);
  const hostKey = (() => {
    try {
      const h = new URLSearchParams(location.hash.slice(1)).get("host");
      if (h) sessionStorage.setItem(`stopout:host:${code}`, h);
      return h ?? sessionStorage.getItem(`stopout:host:${code}`);
    } catch {
      return null;
    }
  })();
  const conn = useRoom<FV>(fkey ? { room: code, role: "facilitator", key: fkey } : null);
  if (!fkey) return <Bare text="This console needs the facilitator link created with the room." />;
  const v = conn.view;
  if (!v) return <Bare text={conn.status === "refused" ? `The server refused this console: ${conn.error}.` : "Connecting…"} />;
  const p = { v, send: conn.send, code, fkey };
  const visible = v.funds.filter((f) => f.visible);
  return (
    <div class="desk">
      <Head {...p} hostKey={hostKey} offsetMs={conn.offsetMs} players={v.players.filter((x) => x.status === "approved").length} funds={visible.length} />
      {conn.status !== "live" && <div class="banner is-warn">Reconnecting to the server…</div>}
      {v.fault && (
        <div class="banner is-warn" role="alert">
          The room paused itself: {v.fault}. Fix the cause, then Resume or Skip phase.
        </div>
      )}
      <div class="desk-grid">
        <div style={{ display: "flex", flexDirection: "column", gap: 24, minWidth: 0 }}>
          {v.room.phase === "lobby" ? <Registration {...p} /> : <Submissions v={v} />}
          <Announce {...p} />
          <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, color: "var(--muted)" }}>
            <span>{v.auctionBook ? `Auction book: ${v.auctionBook.length} player funds bid this round; agents included in the clearing.` : "Auction book: available after bids close."}</span>
            <span>
              {v.lastLockAt ? `Last lock ${new Date(v.lastLockAt).toLocaleTimeString("en-US", { hour12: false })}` : "No round locked yet"} · event log {v.room.seq.toLocaleString("en-US")} entries
            </span>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <Flags {...p} />
          <Devices {...p} />
          <Exports {...p} />
        </div>
      </div>
    </div>
  );
}

function Bare({ text }: { text: string }) {
  return (
    <div class="desk">
      <p class="muted">{text}</p>
    </div>
  );
}

/** Run a command and keep its error on screen until the next one. */
function useCmd(send: Send) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (type: string, payload: Record<string, unknown> = {}): Promise<Ack> => {
    setBusy(true);
    const r = await send(type, payload);
    setBusy(false);
    setError(r.ok ? null : r.error);
    return r;
  };
  return { run, error, busy };
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <span role="alert" style={{ color: "var(--warn)", fontSize: 13 }}>
      {error}
    </span>
  ) : null;
}

function Head({ v, send, hostKey, offsetMs, players, funds, code }: Props & { hostKey: string | null; offsetMs: number; players: number; funds: number }) {
  const now = useNow(250);
  const left = remainingMs(v.room, now, offsetMs);
  const paused = v.room.pausedRemainingMs !== null;
  const { run, error, busy } = useCmd(send);
  const lobby = v.room.phase === "lobby";
  const final = v.room.phase === "final";
  return (
    <header class="desk-head">
      <div>
        <span class="kicker" style={{ fontSize: 12 }}>
          Facilitator console · not shown on the shared monitor
        </span>
        <h1>{v.room.name || "Stop-Out"}</h1>
        <span class="muted" style={{ fontSize: 14 }}>
          {FORMAT[v.room.format] ?? v.room.format} · {players} players · {funds} human funds · room <span class="num">{code}</span>
          {hostKey && (
            <>
              {" · "}
              <a href={`/host/${code}#key=${encodeURIComponent(hostKey)}`} target="_blank" rel="noopener">
                Open shared monitor
              </a>{" "}
              ·{" "}
              <button
                type="button"
                class="linkish"
                style={{ color: "var(--accent)" }}
                onClick={() => navigator.clipboard?.writeText(`${location.origin}/watch/${code}#key=${encodeURIComponent(hostKey)}`)}
              >
                Copy spectator link
              </button>
            </>
          )}
        </span>
      </div>
      <div class="desk-controls">
        <span class="num" style={{ fontSize: 14 }}>
          {v.room.round > 0 ? `R${v.room.round}/${v.room.rounds} · ` : ""}
          {(PHASE_LABEL[v.room.phase] ?? v.room.phase).toUpperCase()}
        </span>
        {left !== null && (
          <span class="num" style={{ fontSize: 32, fontWeight: 500, color: paused ? "var(--muted)" : undefined }}>
            {clock(left)}
          </span>
        )}
        {lobby ? (
          <button class="btn" type="button" disabled={busy || v.room.registrationOpen} onClick={() => run("start")} title={v.room.registrationOpen ? "Close registration first" : undefined}>
            Start round 1
          </button>
        ) : !final ? (
          <>
            <button class="btn" type="button" disabled={busy} onClick={() => run(paused ? "resume" : "pause")}>
              {paused ? "Resume" : "Pause"}
            </button>
            <button class="btn" type="button" disabled={busy || left === null} onClick={() => run("extend", { seconds: 30 })}>
              +30s
            </button>
            <button
              class="btn"
              type="button"
              disabled={busy}
              onClick={() => {
                if (confirm("End this phase now? Entries not yet saved are lost.")) run("next");
              }}
            >
              Skip phase
            </button>
          </>
        ) : null}
        <ErrorLine error={error} />
      </div>
    </header>
  );
}

function Submissions({ v }: { v: FV }) {
  const funds = v.funds.filter((f) => f.visible);
  const phase = v.room.phase;
  const counts = (f: (typeof funds)[number]) => (phase === "trading" ? `${f.submittedMembers} / ${f.members}` : "—");
  const playerName = (id: string | null) => v.players.find((p) => p.playerId === id)?.name ?? "";
  return (
    <section class="panel" aria-label="Submissions">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <h2>Submissions this window</h2>
        <span class="muted" style={{ fontSize: 12 }}>
          Who has submitted, never what. Positions appear after lock.
        </span>
      </div>
      <div class="table-wrap">
        <table class="grid">
          <thead>
            <tr>
              <th scope="col">Fund</th>
              <th scope="col">Role</th>
              <th scope="col">Tier</th>
              <th scope="col">Desk head</th>
              <th scope="col" class="n">
                Submitted
              </th>
              <th scope="col" class="n">
                Connected
              </th>
              <th scope="col">Note</th>
            </tr>
          </thead>
          <tbody>
            {funds.map((f) => {
              const missing = v.players.filter((p) => p.fundId === f.fundId && p.missedRounds > 0);
              const away = missing.length && !f.inactive ? `${missing.map((p) => `${p.name} missed ${p.missedRounds}`).join(", ")}` : "";
              const notes = [f.inactive && "Inactive: no award", away, f.relaunched && "Relaunched", f.openFlag && "Flag open", f.deviceRequest && "Device request"].filter(Boolean).join(" · ");
              return (
                <tr>
                  <th scope="row" style={{ fontWeight: 500 }}>
                    {f.name}
                  </th>
                  <td>{ROLE_LABEL[f.role]}</td>
                  <td>{TIER_LABEL[f.tier]}</td>
                  <td>{playerName(f.deskHead)}</td>
                  <td class="n" style={phase === "trading" && f.submittedMembers < f.members ? { color: "var(--warn)" } : undefined}>
                    {counts(f)}
                  </td>
                  <td class="n" style={f.connectedMembers < f.members ? { color: "var(--warn)" } : undefined}>
                    {f.connectedMembers} / {f.members}
                  </td>
                  <td style={{ fontSize: 13, color: notes ? "var(--warn)" : "var(--muted)" }}>{notes}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {v.counts.submissions && (
        <span class="muted" style={{ fontSize: 13 }}>
          Private forecasts {v.counts.submissions.memberForecasts} · fund forecasts {v.counts.submissions.fundForecasts} · auction bids {v.counts.submissions.bids}
        </span>
      )}
    </section>
  );
}

const ROLES = ["auto", "macro", "bank", "pension", "balanced"] as const;
const TIERS = ["auto", "small", "mid", "large"] as const;

/** Lobby: approve entries, then close registration (optionally fixing an entry's role or tier) and start. */
function Registration({ v, send }: Props) {
  const { run, error, busy } = useCmd(send);
  const [over, setOver] = useState<Record<string, { role?: string; tier?: string }>>({});
  const pending = v.players.filter((p) => p.status === "pending");
  const approved = v.players.filter((p) => p.status === "approved");
  const entries = [
    ...v.teams.map((t) => ({ id: t.teamId, label: t.name, members: approved.filter((p) => p.team === t.name).length })),
    ...approved.filter((p) => !p.team).map((p) => ({ id: `solo:${p.playerId}`, label: `${p.name} (solo)`, members: 1 })),
  ].filter((e) => e.members > 0);
  const close = () => {
    const overrides = Object.fromEntries(
      Object.entries(over)
        .map(([k, o]) => [k, Object.fromEntries(Object.entries(o).filter(([, x]) => x && x !== "auto"))] as const)
        .filter(([, o]) => Object.keys(o).length),
    );
    run("closeRegistration", { overrides });
  };
  return (
    <section class="panel" aria-label="Registration">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 12 }}>
        <h2>Registration</h2>
        <span class="muted" style={{ fontSize: 13 }}>
          {v.players.length} joined · {approved.length} approved · {pending.length} waiting · {v.players.filter((p) => p.attested && p.status !== "rejected").length} accepted the rules
        </span>
      </div>
      {v.room.registrationOpen ? (
        <>
          {pending.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <button class="btn" type="button" disabled={busy} onClick={() => run("approve", { ids: "pending" })}>
                  Approve all {pending.length}
                </button>
              </div>
              <div class="table-wrap">
                <table class="grid">
                  <tbody>
                    {pending.map((p) => (
                      <tr>
                        <th scope="row" style={{ fontWeight: 500 }}>
                          {p.name}
                        </th>
                        <td class="muted">{p.team ?? "solo"}</td>
                        <td style={{ textAlign: "right" }}>
                          <button class="btn" type="button" style={{ minHeight: 36 }} onClick={() => run("approve", { ids: [p.playerId] })}>
                            Approve
                          </button>{" "}
                          <button class="btn" type="button" style={{ minHeight: 36 }} onClick={() => run("reject", { ids: [p.playerId] })}>
                            Reject
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <details>
            <summary style={{ cursor: "pointer", fontSize: 14 }}>Entries and role or tier overrides ({entries.length})</summary>
            <div class="table-wrap" style={{ marginTop: 8 }}>
              <table class="grid">
                <thead>
                  <tr>
                    <th scope="col">Entry</th>
                    <th scope="col" class="n">
                      Players
                    </th>
                    <th scope="col">Role</th>
                    <th scope="col">Tier</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => (
                    <tr>
                      <th scope="row" style={{ fontWeight: 500 }}>
                        {e.label}
                      </th>
                      <td class="n">{e.members}</td>
                      <td>
                        <select class="field" style={{ height: 36 }} aria-label={`Role for ${e.label}`} value={over[e.id]?.role ?? "auto"} onChange={(x) => setOver({ ...over, [e.id]: { ...over[e.id], role: x.currentTarget.value } })}>
                          {ROLES.map((r) => (
                            <option value={r}>{r === "auto" ? "Drawn" : ROLE_LABEL[r]}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select class="field" style={{ height: 36 }} aria-label={`Tier for ${e.label}`} value={over[e.id]?.tier ?? "auto"} onChange={(x) => setOver({ ...over, [e.id]: { ...over[e.id], tier: x.currentTarget.value } })}>
                          {TIERS.map((r) => (
                            <option value={r}>{r === "auto" ? "Drawn" : TIER_LABEL[r]}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <button class="btn" type="button" disabled={busy || approved.length === 0} onClick={() => confirm("Close registration and assign funds? No one can join after this.") && close()}>
            Close registration and assign funds
          </button>
        </>
      ) : (
        <span style={{ fontSize: 14 }}>Registration is closed and funds are assigned. Start round 1 when the room is ready.</span>
      )}
      <ErrorLine error={error} />
    </section>
  );
}

function Announce({ v, send }: Props) {
  const [text, setText] = useState("");
  const { run, error, busy } = useCmd(send);
  return (
    <section class="panel" aria-label="Message to the shared monitor">
      <label class="stack">
        Message to the shared monitor
        <div style={{ display: "flex", gap: 8 }}>
          <input class="field" style={{ fontFamily: "var(--font-text)" }} maxLength={200} value={text} onInput={(e) => setText(e.currentTarget.value)} placeholder="Two minutes to the leaderboard." />
          <button
            class="btn"
            type="button"
            disabled={busy || !text.trim()}
            onClick={async () => {
              if ((await run("announce", { text })).ok) setText("");
            }}
          >
            Post
          </button>
        </div>
      </label>
      {v.announcement && (
        <span style={{ fontSize: 13 }}>
          Showing: “{v.announcement.text}”{" "}
          <button class="linkish" type="button" style={{ color: "var(--accent)" }} onClick={() => run("announce", { text: "" })}>
            Clear
          </button>
        </span>
      )}
      <ErrorLine error={error} />
    </section>
  );
}

function Flags({ v, send }: Props) {
  const { run, error, busy } = useCmd(send);
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [sanction, setSanction] = useState<"none" | "warning" | "forfeit" | "disqualify">("none");
  const name = (id: string) => v.funds.find((f) => f.fundId === id)?.name ?? v.players.find((p) => p.playerId === id)?.name ?? id;
  const open = v.flags.filter((f) => !f.review);
  const decide = async (index: number, outcome: "dismissed" | "upheld") => {
    const f = v.flags[index]!;
    if (outcome === "upheld" && sanction !== "none") {
      const fundIds = f.subjects.filter((s) => v.funds.some((x) => x.fundId === s && x.visible));
      const r = await run("sanction", { kind: sanction, fundIds, rounds: sanction === "forfeit" ? f.rounds : [], note: note || `${f.monitor}: ${f.detail}` });
      if (!r.ok) return;
    }
    const r = await run("reviewFlag", { index, outcome, note: note || outcome });
    if (r.ok) {
      setOpenIdx(null);
      setNote("");
      setSanction("none");
    }
  };
  return (
    <section class="panel" aria-label="Flag queue">
      <h2>Flag queue · {open.length} open</h2>
      {v.flags.length === 0 && <span class="muted" style={{ fontSize: 13 }}>No flags. Monitors run at each clearing, each lock, and at session end.</span>}
      {v.flags.map((f) => (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingBottom: 10, borderBottom: "1px solid var(--line)", opacity: f.review ? 0.6 : 1 }}>
          <b style={{ fontSize: 14 }}>
            {f.monitor}: {f.subjects.map(name).join(" and ")}
          </b>
          <span class="muted num" style={{ fontSize: 12 }}>
            {f.detail} · R{f.rounds.join(", R")}
          </span>
          {f.review ? (
            <span style={{ fontSize: 12 }}>
              {f.review.outcome === "upheld" ? "Upheld" : "Dismissed"}: {f.review.note}
            </span>
          ) : openIdx === f.index ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <textarea class="field" aria-label="Review note" value={note} onInput={(e) => setNote(e.currentTarget.value)} placeholder="What you checked and why" />
              <label class="stack">
                If upheld, sanction
                <select class="field" value={sanction} onChange={(e) => setSanction(e.currentTarget.value as typeof sanction)}>
                  <option value="none">None (record only)</option>
                  <option value="warning">Warning</option>
                  <option value="forfeit">Forfeit the flagged rounds</option>
                  <option value="disqualify">Disqualify from awards</option>
                </select>
              </label>
              <div style={{ display: "flex", gap: 8 }}>
                <button class="btn" type="button" disabled={busy} onClick={() => decide(f.index, "dismissed")}>
                  Dismiss
                </button>
                <button class="btn" type="button" disabled={busy} onClick={() => decide(f.index, "upheld")}>
                  Uphold
                </button>
              </div>
            </div>
          ) : (
            <button class="linkish" type="button" style={{ color: "var(--accent)", fontSize: 13 }} onClick={() => setOpenIdx(f.index)}>
              Review evidence
            </button>
          )}
        </div>
      ))}
      <ErrorLine error={error} />
    </section>
  );
}

function Devices({ v, send }: Props) {
  const { run, error, busy } = useCmd(send);
  if (v.deviceRequests.length === 0) return null;
  return (
    <section class="panel" aria-label="Device approvals">
      <h2>Device approvals</h2>
      {v.deviceRequests.map((d) => (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: 14 }}>
            {d.name}
            {d.fundName ? ` (${d.fundName})` : ""} requests a new device.
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button class="btn" type="button" disabled={busy} onClick={() => run("reviewDevice", { playerId: d.playerId, deviceId: d.deviceId, approved: true })}>
              Approve
            </button>
            <button class="btn" type="button" disabled={busy} onClick={() => run("reviewDevice", { playerId: d.playerId, deviceId: d.deviceId, approved: false })}>
              Reject
            </button>
          </div>
        </div>
      ))}
      <ErrorLine error={error} />
    </section>
  );
}

function Exports({ v, send, code, fkey }: Props) {
  const { run, error, busy } = useCmd(send);
  const [dlError, setDlError] = useState<string | null>(null);
  const download = async (path: string, file: string) => {
    setDlError(null);
    try {
      const res = await fetch(`/api/rooms/${code}/${path}`, { headers: { "x-stopout-key": fkey } });
      if (!res.ok) throw new Error(String(res.status));
      const blob = path === "log" ? new Blob([JSON.stringify(await res.json(), null, 1)], { type: "application/json" }) : await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch {
      setDlError("The download failed. Check the connection and try again.");
    }
  };
  const final = v.room.phase === "final";
  const confirmed = v.awardsConfirmedAt !== null;
  return (
    <section class="panel" aria-label="Awards and exports">
      <h2>Awards and exports</h2>
      <button class="btn" type="button" disabled={busy || !final || v.openFlags > 0 || confirmed} onClick={() => run("confirmAwards")}>
        {confirmed ? "Awards confirmed" : v.openFlags > 0 ? `Confirm awards · locked, ${v.openFlags} ${v.openFlags === 1 ? "flag" : "flags"} open` : final ? "Confirm awards" : "Confirm awards · after the last round"}
      </button>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button class="btn" type="button" onClick={() => download("export/results.csv", `${code}-results.csv`)}>
          Results CSV
        </button>
        <button class="btn" type="button" onClick={() => download("log", `${code}-event-log.json`)}>
          Event log
        </button>
        <button class="btn" type="button" onClick={() => download("export/auctions.csv", `${code}-auctions.csv`)}>
          Auction breakdown
        </button>
      </div>
      <ErrorLine error={error ?? dlError} />
    </section>
  );
}
