import { useEffect, useState } from "preact/hooks";
import { deviceId, loadSeat, type Seat, saveSeat } from "../lib/identity.ts";
import { getJson, postJson, useRoom } from "../lib/net.ts";
import { Auction } from "./Auction.tsx";
import { Briefing } from "./Briefing.tsx";
import { Final } from "./Final.tsx";
import { FundCard } from "./FundCard.tsx";
import { FundForecast, PrivateForecast } from "./Forecast.tsx";
import { Huddle } from "./Huddle.tsx";
import { Lobby } from "./Lobby.tsx";
import { Foot, OpenCard, PhoneHead, type PV } from "./parts.tsx";
import { Results } from "./Results.tsx";
import { Trading } from "./Trading.tsx";

/** The player's phone: join, then one screen per phase. */
export default function PlayerApp({ code }: { code: string }) {
  const [seat, setSeat] = useState<Seat | null>(() => loadSeat(code));
  if (!seat) return <Join code={code} onSeat={(s) => (saveSeat(code, s), setSeat(s))} />;
  return <Playing code={code} seat={seat} onLeave={() => (saveSeat(code, null), setSeat(null))} />;
}

function Join({ code, onSeat }: { code: string; onSeat: (s: Seat) => void }) {
  const [info, setInfo] = useState<{ ok: boolean; name?: string; registrationOpen?: boolean; error?: string } | null>(null);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"solo" | "create" | "join">("solo");
  const [team, setTeam] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cid] = useState(() => `join-${crypto.randomUUID()}`);

  useEffect(() => {
    getJson<typeof info>(`/api/rooms/${code}`)
      .then(setInfo)
      .catch(() => setInfo({ ok: false, error: "could not reach the server" }));
  }, [code]);

  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const teamField = mode === "create" ? { create: team } : mode === "join" ? { code: team } : undefined;
    try {
      const r = await postJson<{ ok: boolean; error?: string; playerId?: string; token?: string; teamCode?: string | null }>(`/api/rooms/${code}/join`, {
        name,
        deviceId: deviceId(),
        cid,
        ...(teamField ? { team: teamField } : {}),
      });
      if (r.ok && r.playerId && r.token) onSeat({ playerId: r.playerId, token: r.token, teamCode: r.teamCode ?? null });
      else setError(r.error ?? "could not join");
    } catch {
      setError("could not reach the server; try again");
    }
    setBusy(false);
  };

  const closed = info?.ok && info.registrationOpen === false;
  return (
    <main class="phone">
      <header class="phone-head">
        <div class="row">
          <span class="phase">JOIN</span>
          <span class="num muted">Room {code}</span>
        </div>
        <h1 class="title" style={{ fontSize: 22 }}>{info?.name || "Stop-Out"}</h1>
      </header>
      {info && !info.ok && <div class="banner is-warn">No room has the code {code}. Check the code on the shared screen.</div>}
      {closed && <div class="banner is-warn">Registration for this session has closed.</div>}
      <form class="phone-section" onSubmit={submit}>
        <label class="stack">
          Display name (shown on the leaderboard)
          <input class="field" style={{ fontFamily: "var(--font-text)" }} maxLength={24} value={name} onInput={(e) => setName(e.currentTarget.value)} autocomplete="nickname" required />
        </label>
        <div class="stack" style={{ gap: 6, display: "flex", flexDirection: "column", fontSize: 13, color: "var(--muted)" }}>
          Playing as
          <div class="seg" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }} role="group" aria-label="Playing as">
            {(
              [
                ["solo", "Solo"],
                ["create", "New team"],
                ["join", "Join team"],
              ] as const
            ).map(([k, label]) => (
              <button type="button" aria-pressed={mode === k ? "true" : "false"} onClick={() => setMode(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {mode !== "solo" && (
          <label class="stack">
            {mode === "create" ? "Team name" : "Team code (from a teammate's phone)"}
            <input class="field" style={mode === "create" ? { fontFamily: "var(--font-text)" } : { letterSpacing: 3 }} maxLength={mode === "create" ? 32 : 5} value={team} onInput={(e) => setTeam(e.currentTarget.value)} required autocapitalize={mode === "join" ? "characters" : "words"} />
          </label>
        )}
        <span style={{ fontSize: 12, color: "var(--muted)" }}>
          Teams have 2 to 5 players and share one fund. Solo players run a fund alone. The facilitator approves each entry.
        </span>
        <button class="btn-primary" type="submit" disabled={busy || !name.trim() || closed || (info !== null && !info.ok)}>
          {busy ? "Joining…" : "Join"}
        </button>
        {error && (
          <span role="alert" style={{ color: "var(--warn)", fontSize: 13 }}>
            {error}
          </span>
        )}
      </form>
    </main>
  );
}

function Playing({ code, seat, onLeave }: { code: string; seat: Seat; onLeave: () => void }) {
  const conn = useRoom<PV>({ room: code, role: "player", token: seat.token, deviceId: deviceId() });
  const [card, setCard] = useState(false);
  const v = conn.view;

  if (!v) {
    const refusedForGood = conn.status === "refused" && conn.error && /unknown player token|not approved|no such room/.test(conn.error);
    return (
      <main class="phone">
        <header class="phone-head">
          <span class="phase">STOP-OUT</span>
        </header>
        <section class="phone-section">
          {conn.status === "refused" ? (
            <>
              <p style={{ margin: 0 }}>{conn.error === "this device is waiting for the facilitator's approval" ? "This phone is new for your entry. The facilitator needs to approve it; this page will open once they do." : `The server refused this phone: ${conn.error}.`}</p>
              {refusedForGood && (
                <button class="btn" type="button" onClick={onLeave}>
                  Join again
                </button>
              )}
            </>
          ) : (
            <p style={{ margin: 0 }} class="muted">
              Connecting…
            </p>
          )}
        </section>
      </main>
    );
  }

  const props = { v, offsetMs: conn.offsetMs, send: conn.send };
  let screen;
  if (card && v.fund) screen = <FundCard v={v} onClose={() => setCard(false)} />;
  else if (!v.fund || v.room.phase === "lobby") screen = <Lobby {...props} seat={seat} onCard={() => setCard(true)} />;
  else
    switch (v.room.phase) {
      case "briefing":
        screen = <Briefing {...props} onCard={() => setCard(true)} />;
        break;
      case "privateForecast":
        screen = <PrivateForecast {...props} />;
        break;
      case "huddle":
        screen = <Huddle {...props} />;
        break;
      case "auctionBidding":
        screen = <Auction {...props} />;
        break;
      case "trading":
        screen = <Trading {...props} />;
        break;
      case "forecast":
        screen = <FundForecast {...props} />;
        break;
      case "debrief":
        screen = <Results {...props} />;
        break;
      case "final":
        screen = <Final {...props} />;
        break;
      default:
        screen = (
          <main class="phone">
            <PhoneHead v={v} offsetMs={conn.offsetMs} />
            <Foot note="Waiting for the next phase." />
          </main>
        );
    }
  return (
    <>
      {conn.status !== "live" && (
        <div class="banner is-warn" role="status">
          Reconnecting. Your last saved entry still counts.
        </div>
      )}
      <OpenCard.Provider value={v.fund ? () => setCard(true) : null}>{screen}</OpenCard.Provider>
    </>
  );
}
