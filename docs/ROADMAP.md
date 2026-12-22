# Roadmap

Ten weeks to a pilot is an estimate for one or two part-time developers. Each phase lists its exit criterion. Data gathering for every asset, and the FOMC minutes and statements, is the last build phase; everything before it runs on synthetic windows.

| # | Phase | Status | Exit criterion |
| --- | --- | --- | --- |
| 0 | Repository setup | Done | First CI run passes |
| 1 | Data pipeline | Built | Every episode file passes the schema check |
| 2 | Engine core | Done (merged) | The spec's worked examples pass as unit tests |
| 3 | Calibration | Done (merged; reruns on real windows in phase 8) | No passive strategy in the top quartile; bid-to-cover 2.3 to 2.6; under 1 false flag per session |
| 4 | Server | Done (merged) | A full simulated session runs headless |
| 5 | Clients | Done (merged; real-phone check in the pilot) | Each screen matches its mockup |
| 6 | Prep kit and content templates | Built (merged; second-person review open) | The glossary and worked examples are reviewed by a second person |
| 7 | Testing and hardening | Done (branch `p7/hardening`) | No dropped locks with 1,000 bots plus spectators |
| 8 | Data gathering (last) | Not started | All 9 game and 5 practice windows build with full coverage; every episode pack is reviewed by a second person; calibration checks rerun on real windows |
| 9 | Pilot | Not started | One 5-person remote session and one 50+ in-person session with no forced restarts |

## Phase 1: data pipeline

- [x] Window definitions for 9 game episodes and 5 practice windows (`data/episode_windows.json`)
- [x] FRED builder with caching, daily paths, window highs and lows, trailing 1-year 10y average
- [x] Schema validator with missing-series and partial-coverage reporting
- [x] Analyst-panel statistics from pre-window data only (shift-invariant)

The open data items moved to phase 8.

## Phase 2: engine core

First pull request (formulas, all tested against the spec's worked examples):

- [x] Seeded random numbers for replayable draws
- [x] Curve interpolation and level shift
- [x] Exact semiannual bond pricing, duration, convexity, par-bond round return
- [x] Cash, repo, S&P futures, steepener with carry, and the sleeve round return
- [x] Trading cost with the VIX stress multiplier and forced-sale multiple
- [x] Initial margin, variation margin, unencumbered buffer, shortfall penalty
- [x] Drawdown stop, blow-up test, relaunch and re-tiering, fund-size draw
- [x] Pension liability return and bank run probability
- [x] Episode blinding offset draw
- [x] Auction clearing: non-competitive first, single price, proration, 35% cap, tail, bid-to-cover, class shares
- [x] Scoring pieces: interval score, percentile ranks, round points, IR*, window-scaled tau, forecast points, penalties, award tie-breaks

Second pull request (round resolution, built on the formulas):

- [x] Round resolution: drift positions, apply trades and costs, price the round, check pooled margin at the worst point of the daily path, execute forced sales, update return indices, apply drawdown stops and blow-ups with relaunch
- [x] Role mandates and allocation checks (limits, repo, initial margin); role benchmarks
- [x] Blinded market windows built from episode files
- [x] Bank AFS/HTM book accounting, deposit-run execution, final mark
- [x] Market agents (five types, three house dealers) and hidden house funds (benchmark, trend, carry)
- [x] Full score assembly across rounds for funds and team members, including six-round sessions, with a leaderboard that hides house funds
- [x] Surveillance monitors: mirror pairs, auction clusters, copy timing (in person and remote), account integrity
- [x] Event log, pure session reducer, deterministic round resolution, replay that recomputes every logged result, scores with forfeits and disqualification
- [x] Auction rounds: bid rules by tier (non-competitive limit, three competitive bids, dealer obligation, limits checked as if fully filled), clearing with seeded agent bids, tail impact on the secondary 10y, awards landing in members' positions at the stop-out, the desk head's assignment, and replay of every clearing

Session plans and scale (built on the engine core):

- [x] Session plans: presets (Standard, Calm market, Stress, Auction focus, Teaching), user-defined parameters within bounds, locked rules, and per-round markets (curated episode, custom real dates, fictional, uploaded table) with per-round auction, bias, bank-run, cost, and blinding settings
- [x] Fictional market generator (start curve, end shift by tenor, waypoints, pinned seeded noise, VIX and equity paths) and uploaded-path import, with realism warnings
- [x] Plan validation (errors block, warnings inform), the standard plan from curated episodes, and the resolved plan written to the log so replay is exact
- [x] 5 to 1,000 players: session-size check and an aggregate cap on non-competitive bids

v1 simplifications to revisit in calibration: the tail impact persists for the whole round; an awarded bond's coupon equals the stop-out (bought at par); a bank's awards are booked AFS.

## Phase 3: calibration

- [x] Synthetic regime windows (calm, selloff, rally, stress, inflation scare, whipsaw) drawn from the fictional market generator, so calibration does not wait for real data
- [x] Simulation harness: bots for each role and strategy (passive, momentum, carry, random, informed, gambler) with their own styles, full sessions run headless through the engine, planted colluders, and the targets reported (`pnpm --filter @stop-out/engine calibrate`)
- [x] Auction agents tuned: base non-dealer demand and a shared auction tone, so bid-to-cover and tails match recent 10-year auctions
- [x] Surveillance scaled with the fund count: a chance test on every pairwise monitor at a false-flag budget, copy timing on active positions with a size match, and auction rings tested across a session's auctions
- [x] Each preset simulated
- [x] Preflight: rehearse a facilitator's plan with bots and warn about harsh rounds, weak auctions, and noisy thresholds
- [x] Locked-rule findings decided: a collateral pool for margin (bonds beyond capital and shorts financed at VIX-scaled haircuts, buffered by cash and 2y notes), and the drawdown stop measured on active return at $4\tau$
- [x] Tune τ, $s_0$, κ, η, and the penalty frequencies: τ set from each role's capacity, stop at $4\tau$, $s_0$, κ, and η kept after sweeps
- [ ] Rerun on curated episodes once phase 8 has built them

## Phase 4: server

- [x] Session server: event log persistence, phase timers, lock, resolution, reveal
- [x] Each auction round's agent market state built from the episode's analyst panel and tags
- [x] Plan storage, round opening from the plan, CSV parsing for uploaded paths, and the preflight run
- [x] Reconnect-safe client protocol: full views on every push, idempotent commands by client id, rate limits
- [x] Exit: a full simulated session runs headless (30 bots with a server restart in the test suite; 300 and 1,000 bots checked by hand with zero replay mismatches)
- [x] Capital return for a missed round (phase 7)
- [ ] Deferred: the moderator role (bulk approval and flag triage by a second facilitator), late joins (v1 closes registration before round 1), and team confirmation of auction award splits
- [x] Phase 7 load test: 1,000 bots and 50 spectators over real sockets with a server crash, no dropped locks (see docs/TESTING.md). Venue Wi-Fi is tested in the pilot

## Phase 5: clients

- [x] Player phone: join (solo or team), lobby, fund card, briefing, private forecast, huddle with capital moves, auction bids and award split, trading with live limit and margin checks, fund forecast, results, and final
- [x] Shared monitor: join screen with QR code, briefing, auction open and results, status, debrief with the curve and room positioning, leaderboard (top 10 plus the distribution), and final; the spectator link shows the same screens read-only
- [x] Facilitator console: start, pause, extend, skip; registration with role and tier overrides; submissions; announcements; flag review with sanctions; new-device approval; awards confirmation and CSV exports
- [x] Facilitator plan editor: preset picker, parameter fields with bounds, per-round market builder (fictional, curated, custom dates, CSV upload) with a live chart and realism warnings, the plan check and preflight, and room creation
- [x] Exit: each screen matches its mockup (checked against screenshots from a full browser session; `pnpm --filter @stop-out/web walkthrough`)
- [x] Phase 7: accessibility scan (axe-core, WCAG 2.1 A and AA) on every walkthrough screen, and phone layouts at 320, 360, and 412 px with no sideways scrolling
- [ ] Pilot: the manual checklist in docs/TESTING.md on a real iPhone (Safari) and Android phone (Chrome), with VoiceOver and TalkBack

## Phase 6: prep kit and content templates

- [x] Content package: the rules sheet (penalty sizes and thresholds read from the engine), the attestation, fund cards, a 26-term glossary, the briefing markup, and a word-level redline tool
- [x] Rules sheet and attestation on every phone in the lobby; the server records each acceptance, the console counts them, and bots accept
- [x] Glossary, seven worked examples (computed by the engine on fixed markets), and the offline sandbox, built into one HTML file that opens from disk with no network; a command-line sandbox and examples printer give the same numbers
- [x] Templates for briefings (CPI, payrolls, FOMC, auction preview, custom) and debrief cards, with a writer guide; FOMC redlines render as struck and inserted words on the monitor and phones
- [ ] Practice windows are fixed fictional draws, one per regime, until phase 8 builds the five reserved real windows; then the sandbox switches to them and the analyst toolkit gets their unblinded data
- [ ] Exit: the glossary and worked examples are reviewed by a second person

## Phase 7: testing and hardening

- [x] Load and fault test: 1,000 bots and 50 spectators over real sockets, with network latency, drops and reconnects, a share of clients on HTTP long-polling, last-second entries, and a server crash mid-trading; every entry acknowledged before the deadline is in the lock (`scripts/loadtest.ts`)
- [x] Lock grace: entries that arrive up to 1 s after the bell still count, so an entry sent on time is never lost in flight; phones close their inputs at the bell and send any unsaved draft in the last 300 ms
- [x] Missed rounds: a member who sends nothing in two straight rounds has their capital moved to the desk head; a fund whose members all miss two straight rounds is ranked but cannot win an award
- [x] Replay at 1,000 players went from 47 s to under 1 s; shared views are built once per push
- [x] Fuzzing: hostile payloads for every command, malformed HTTP bodies, URLs, and handshakes; prototype-pollution guards
- [x] Engine property tests: auction clearing, ranks, interval scores, session points, bond pricing, allocation checks, and round resolution over random cases; found and fixed resolution of a member with no capital
- [x] Hardening: an optional organizer key for room creation and preflights, a cap on open rooms and on players per room, constant-time key checks, security headers, and preflights in a worker thread (a 1,000-player preflight blocked the server for 35 s)
- [x] Accessibility scan and narrow-phone layouts in the browser walkthrough
- [x] Exit: no dropped locks with 1,000 bots plus spectators

## Phase 8: data gathering (last)

- [ ] Treasury yields and the VIX through FRED's official API with a free key (FRED's CDN refuses the graph-download endpoint from cloud containers)
- [ ] Equity total return for every window; FRED's S&P 500 starts 2016-11-07, so 1994, 2008, and 2013 (game) and 2004 and 2011 (practice) need another source, such as CRSP through WRDS or Bloomberg
- [ ] The broad dollar index for the agents' dollar bias
- [ ] FOMC statements and minutes for every window, for the redlines and briefings
- [ ] Release values used in briefings (CPI, payrolls, auction results), checked against the original releases
- [ ] Licensing check on FRED, S&P, and Cboe data before any built file is published or served
- [ ] Decide on the 2020 window (see data/README.md)
- [ ] Pipeline builds for custom real date ranges in a plan, with the same schema and coverage checks
- [ ] Episode packs: human-written briefings, FOMC redlines, debrief cards, agent biases, auction rounds
- [ ] Analyst toolkit: unblinded practice-window data, analyst-panel statistics, and the sandbox functions for backtesting
- [ ] One-page release-reaction note per practice window for fundamental players
- [ ] Rerun the calibration checks on the real windows
