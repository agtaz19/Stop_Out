# Stop-Out session server

One Node process runs every room. It is authoritative for phases, timers, locks, limits, prices, agent bids, scoring, and surveillance; clients only send inputs and render views.

## Run

```bash
pnpm --filter @stop-out/server start
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | HTTP and WebSocket port |
| `HOST` | `0.0.0.0` | Bind address |
| `STOPOUT_DB` | `stopout.sqlite` | SQLite event log; rooms are rebuilt from it at start |
| `STOPOUT_DATA` | the repository's `data/` | Built episode files for curated and custom real rounds |
| `STOPOUT_WEB` | `../web/dist` | Built clients; any GET outside `/api/` that is not a file gets `index.html`. Unset or missing, the server runs API-only |
| `STOPOUT_ADMIN_KEY` | unset | Organizer key. When set, creating a room and running a preflight need it in the `x-stopout-admin` header; the plan editor asks for it. Set it on any server the public can reach |

A full session played by bots over real sockets, for a quick check after a change:

```bash
pnpm --filter @stop-out/server headless -- --players=60 --rounds=6
```

It prints the final standings, flags, bot input errors, and the number of replay mismatches (it exits nonzero if any).

The load and fault test runs the server as a child process and plays a session with bots that add latency, drop and reconnect, use long-polling, and send last-second entries; it kills the server mid-trading and restarts it on the same database:

```bash
node --disable-warning=ExperimentalWarning apps/server/scripts/loadtest.ts --players=1000 --spectators=50 --rounds=3 --crash-round=2
```

It passes only with no dropped locks, no entry refused before its deadline, no replay mismatches, and every client at the final screen. See docs/TESTING.md.

## Design

- **Event-sourced.** Every room is a sequence of events in SQLite: the engine's events (draw, rounds, inputs, locks, results, flags, sanctions) and room events (joins, approvals, phase starts, pauses, desk heads, flag reviews). State is rebuilt by replaying the log, so a crash costs at most the inputs in flight. `GET /api/rooms/:code/replay` recomputes every round result from the inputs and reports any difference.
- **Timers on the server clock.** Each phase has a deadline from the plan's timers. A pause stores the time left; a restart re-arms the timer from the log. Rooms created with `timeScale` below 1 (tests and headless runs only, behind `allowTimeScale`) keep each phase at least 300 ms.
- **Faults pause the room.** If a phase change throws, the room pauses where it is, the facilitator's view shows the fault, and resuming retries. Other rooms are unaffected.
- **Lock grace.** A phase timer fires 1 s after its deadline (`LOCK_GRACE_MS`; half the phase in sped-up test rooms), so an entry sent before the bell and still in flight is accepted. Phones stop taking input at the bell.
- **Desk heads.** The rotation is drawn at registration close. If the scheduled head is not connected, or has missed two straight rounds, when a round opens, the next present member takes the round; the choice is logged.
- **Missed rounds.** A seated member who sends no entry in a round's open phases has missed it. After two straight misses (`MISSED_ROUNDS_LIMIT`), the member's capital moves to the desk head when the next round opens (`capital.returned`, outside the 20% budget). A fund whose members have all missed two straight rounds is inactive: still ranked, not eligible for an award.
- **Limits.** Each room holds at most 1,000 players, and the server holds at most 100 open rooms (`maxOpenRooms`). Preflights run one at a time in a worker thread. Keys are compared in constant time, and every response carries a content security policy, `nosniff`, `no-referrer`, and a no-framing rule.
- **Surveillance.** Auction-cluster checks run at each clearing and account-integrity checks at each lock. Mirror pairs, copy timing, and auction rings run once at session end, as they were calibrated (docs/CALIBRATION.md).
- **What each screen sees.** A player sees their own fund, a blinded market without dates or tags, their team's private forecasts once the entry window closes, and the leaderboard only in leaderboard rounds. The host and spectators see aggregates, the top 20, and a histogram. The facilitator sees positions only from each lock. Episodes and offsets are revealed at the final.

## Protocol

### HTTP

| Route | Use |
| --- | --- |
| `GET /healthz` | Liveness and room count |
| `GET /api/organizer` | Whether this server needs the organizer key |
| `POST /api/plans/check` | Validate a session plan; with `preflight: true`, also run bot sessions on it (organizer key when set; one at a time, 429 while another runs) |
| `POST /api/plans/csv` | Parse an uploaded market path; returns rows or every error with its line |
| `POST /api/rooms` | Create a room from a plan (organizer key when set; 503 at the open-room cap). Returns the room code, the facilitator key, and the host key (shown once; only hashes are stored) |
| `GET /api/rooms/:code` | Public room header (plan name, format, phase, whether registration is open) |
| `POST /api/rooms/:code/join` | `{ name, deviceId, team?: { create } \| { code }, cid }`. Returns the player id, a player token, and the team's join code |
| `GET /api/rooms/:code/log` | The full event log (header `x-stopout-key`: facilitator key) |
| `GET /api/rooms/:code/replay` | Replay check (same header) |
| `GET /api/rooms/:code/export/results.csv` | Standings with score parts and penalties (same header) |
| `GET /api/rooms/:code/export/auctions.csv` | Every auction's clearing and each player fund's bids and awards (same header). Cells that start with `=`, `+`, `-`, or `@` are prefixed so spreadsheets treat them as text |
| `GET /api/plans/context` | Presets, parameter bounds, curated episodes, and regimes for the plan editor |

### Socket

Connect with Socket.IO and `auth: { room, role, token | key, deviceId }`. A player's token on a device the account has not used is held until the facilitator approves that device; the connection is refused with a waiting message and the phone retries. Role is `player` (with the token from join), `host` or `spectator` (host key), or `facilitator` (facilitator key).

The server pushes `view` events: a full view for that screen, sent whenever it changes (players at most every 50 ms, host and facilitator at most every 250 ms). A reconnecting client needs nothing else; the next view is the whole state it needs.

Clients send `cmd` with an acknowledgment callback: `{ type, cid, ...payload }` answered with `{ ok, error? }`. The `cid` is a client-chosen id; a command retried with the same `cid` is applied once and gets the first answer. Each connection may send 10 commands a second.

| Player command | Phase | Payload |
| --- | --- | --- |
| `attest` | any (lobby on the phone) | none; records that the player accepted the rules sheet's attestation, once |
| `memberForecast` | private forecast | `lower`, `upper` (decimal yield) |
| `moveCapital` | huddle (desk head) | `moves: [{ from, to, amount }]`, at most 20% of fund capital a round |
| `tagBank` | huddle (bank desk head) | `tag: "htm" \| "afs"` |
| `bid` | auction bidding (desk head) | `bid` (competitive tranches or a noncompetitive size) |
| `assign` | after the clearing (desk head) | `byMember: { playerId: amount }` |
| `allocation` | trading | `weights` for the player's own sleeve |
| `fundForecast` | forecast (desk head) | `lower`, `upper` |

| Facilitator command | Payload |
| --- | --- |
| `approve`, `reject` | `ids` (player ids or `"pending"`) |
| `closeRegistration` | `overrides?: { entryId: { role?, tier? } }` |
| `start`, `next`, `pause`, `resume` | none |
| `extend` | `seconds` |
| `sanction` | `kind` (`warning`, `forfeit`, or `disqualify`), `fundIds`, `rounds` (required for a forfeit), `note` |
| `reviewFlag` | `index`, `outcome: "dismissed" \| "upheld"`, `note` |
| `reviewDevice` | `playerId`, `deviceId`, `approved` |
| `announce` | `text` (at most 200 characters; empty clears it). Shown on the monitor and phones |
| `confirmAwards` | none. Final phase only, once, with every flag reviewed |

## Not in v1

Late joins after registration closes, the moderator role (bulk approval and flag triage by a second facilitator), and confirming auction award splits with the team before they post. Finished rooms stay in memory, and every room in the database is rebuilt at start. For a series of events, start each event with a new `STOPOUT_DB` file; the old file keeps the logs and exports.
