# Testing

Every suite below runs in CI on each push to `main` and each pull request, except the 1,000-bot load test, which is run by hand before a release and before each live event. The device checklist at the end is manual.

## Suites

| Suite | Command | What it checks |
| --- | --- | --- |
| Unit and integration | `pnpm test` | Engine (pricing, auctions, risk, scoring, sessions, calibration), content, server rooms and sockets, web logic, prep kit |
| Engine properties | part of `pnpm test` (`packages/engine/test/properties.test.ts`) | Invariants over hundreds of seeded random cases: an auction never sells more than the offering and fills nothing above the stop-out; ranks lie in $[0, 1]$, keep order, and tie fairly; interval scores equal width plus $10\times$ the miss; session points stay within 1,000 before penalties; bond prices fall as yields rise; allocation checks do not depend on fund size; round resolution stays finite for any allowed book in any regime, banks included |
| Fuzz | part of `pnpm test` (`apps/server/test/fuzz.test.ts`) | Hostile payloads for every player and facilitator command, malformed HTTP bodies and URLs, forged handshakes, command floods, and prototype-pollution attempts. The room must answer every input, its log must replay to the same state, and a restart must rebuild it exactly |
| Headless session | `pnpm --filter @stop-out/server headless -- --players=60 --rounds=6` | A full session played by bots over real sockets |
| Browser walkthrough | `pnpm --filter @stop-out/web walkthrough` (after `build`) | A full session in Chromium: a phone at 390 px, the monitor, the console, the plan editor, and the spectator view. Every screen is scanned with axe-core (WCAG 2.1 A and AA) and every phone screen is checked for sideways scrolling at 320, 360, and 412 px. Findings go to `a11y.json` beside the screenshots |
| Load and fault | `node --disable-warning=ExperimentalWarning apps/server/scripts/loadtest.ts` | See below. CI runs 200 bots; the release check runs 1,000 |
| Prep kit | `pnpm --filter @stop-out/prep check` | The single-file kit opens from disk with no network and its numbers match the engine |
| Data pipeline | `python -m unittest discover -s data/tests` | Episode builds and schema checks, offline |

## Load and fault test

`apps/server/scripts/loadtest.ts` starts the server as a child process on a temporary SQLite file and plays a full session against it:

- **Players.** Bots join in batches and play every phase. Each adds 0 to 150 ms of latency before sending and after each answer. One in ten uses HTTP long-polling instead of WebSockets.
- **Faults.** At every phase change, 5% of bots drop their connection for 0.2 to 2 s and reconnect. One bot in ten never drops, and those bots measure how fast views arrive.
- **Last-second entries.** 20% of bots send a second allocation in the last 250 ms before the bell.
- **Crash.** The server is killed with `SIGKILL` halfway through trading in the crash round, then restarted on the same database and port. Every client reconnects on its own.
- **Spectators and facilitator.** Spectators watch on the host key. The facilitator advances each phase.

After the final, the test reads the event log and compares every bot's last acknowledged allocation with the allocation the room locked. It passes only if:

1. No lock dropped an acknowledged entry.
2. No entry sent before its deadline was refused.
3. The replay check finds no mismatch.
4. Every bot and spectator reached the final screen.
5. The crash happened.

Options: `--players`, `--spectators`, `--rounds`, `--time-scale` (phase timers are scaled down; default 0.05), `--seed`, `--latency`, `--polling`, `--drop`, `--late`, and `--crash-round` (0 for no crash).

### Results

Run on the phase 7 code (3 rounds, phase timers at 5% of their plan length, 150 ms latency, 10% long-polling, 5% drops per phase change, 20% last-second entries, crash in round 2). Measured in a 4-core cloud container, with the bots on the same machine as the server.

| Measure | 200 bots, 20 spectators (CI) | 1,000 bots, 50 spectators |
| --- | --- | --- |
| Result | Pass | Pass |
| Allocations sent / acknowledged | 729 / 727 | 3,591 / 3,530 |
| Unanswered (sent while the server was down; checked against the lock) | 2 | 61 |
| Refused before the deadline | 0 | 0 |
| Dropped locks | 0 | 0 |
| Replay mismatches | 0 | 0 |
| Reconnects | not recorded | 1,947 |
| View delay after a phase change, p50 / p95 / p99 | 77 / 282 / 292 ms | 125 / 480 / 619 ms |
| Lock to results, per round | 110 to 143 ms | 411 to 571 ms |
| Server peak memory | 157 MB | 351 MB (222 MB heap) |
| Server CPU over the session | not recorded | 12.3 s |
| Event-loop delay p99 / max | not recorded | 33 ms / 1.8 s (the catch-up right after the crash restart) |
| Wall time | 80 s | 86 s |

Bot errors in the 1,000-bot run were timeouts during the crash and drops (138) and 39 private forecasts sent after that phase had closed. The private-forecast window lasts 0.75 s at this time scale, so some bots reach it late; at real timers it lasts 15 s.

The test does not measure venue Wi-Fi or real phones. One process on one machine served every client here; the pilot checks the network.

## What phase 7 found and fixed

- **Entries lost in flight.** At 100 bots, 20 allocations sent before the bell arrived after it and were refused. The server now accepts entries for 1 s after each deadline (`LOCK_GRACE_MS`), and phones stop taking input at the bell and send any unsaved draft in the last 300 ms instead of waiting for the 1.2 s autosave.
- **Replay freeze.** The replay check copied the whole session state for every event and took 47 s at 1,000 players, blocking the server. It now applies events in place and takes under 1 s.
- **Views built per client.** Every spectator built its own copy of the host view, and every phone rebuilt the round summary and market. Each is now built once per push and shared, and unchanged views are not resent.
- **Prototype pollution.** A `__proto__` key in a command payload could reach `Object.prototype`. Every lookup keyed by client input now checks own properties only.
- **A member with no capital.** A member whose capital had all moved to the desk head made round resolution throw (and a bank sleeve gain a placeholder dollar). Such a member now holds nothing and earns nothing that round.
- **Preflight blocked the server.** A 1,000-player preflight ran for 35 s on the main thread, which would have stalled every live room on the server. It now runs in a worker thread, one at a time.

## Device checklist (manual, before the pilot)

Chromium emulation covers layout and the automated accessibility rules. It does not cover Safari's rendering, real touch input, on-screen keyboards, or screen readers. Before the pilot, on one recent iPhone (Safari) and one Android phone (Chrome):

- [ ] Join by QR code and by typing the room code; create a team, join it from a second phone
- [ ] Read and accept the rules sheet; the attestation is recorded on the console
- [ ] Each phase screen fits without sideways scrolling, in portrait, with the largest system text size
- [ ] Number fields open the numeric keyboard; the keyboard does not cover the submit button
- [ ] Steppers respond to single taps without zooming the page
- [ ] Lock the phone for 30 s during trading and unlock: the screen reconnects and shows the current phase
- [ ] Switch from Wi-Fi to cellular during trading: the draft survives and the last saved entry counts
- [ ] The bell: inputs close at 0:00 and the phone shows the closed note
- [ ] VoiceOver (iPhone) and TalkBack (Android): every control is announced with its name and value, and the timer is not read out every second
- [ ] The shared monitor on the venue projector at 1080p: the leaderboard and curve are legible from the back row
