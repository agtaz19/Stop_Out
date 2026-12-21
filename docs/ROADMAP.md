# Roadmap

Ten weeks to a pilot is an estimate for one or two part-time developers. Each phase lists its exit criterion.

| # | Phase | Status | Exit criterion |
| --- | --- | --- | --- |
| 0 | Repository setup | Done | First CI run passes |
| 1 | Data pipeline | Built; equity source open | Every episode file passes the schema check |
| 2 | Engine core | Built (4 PRs to merge); one follow-up open | The spec's worked examples pass as unit tests |
| 3 | Calibration | Not started | No passive strategy in the top quartile; bid-to-cover 2.3 to 2.6; under 1 false flag per session |
| 4 | Server | Not started | A full simulated session runs headless |
| 5 | Clients | Not started | Each screen matches its mockup |
| 6 | Content and prep kit | Not started | Every episode pack reviewed by a second person |
| 7 | Testing | Not started | No dropped locks with 100 bots plus spectators |
| 8 | Pilot | Not started | One 5-person remote session and one 50+ in-person session with no forced restarts |

## Phase 1: data pipeline

- [x] Window definitions for 9 game episodes and 5 practice windows (`data/episode_windows.json`)
- [x] FRED builder with caching, daily paths, window highs and lows, trailing 1-year 10y average
- [x] Schema validator with missing-series and partial-coverage reporting
- [ ] Choose an equity total-return source for 1994, 2008, 2013, 2004, and 2011 (FRED's S&P 500 starts 2016-11-07)
- [ ] Licensing check on FRED, S&P, and Cboe data before any built file is committed or published
- [x] Analyst-panel statistics from pre-window data only (shift-invariant)
- [ ] Decide on the 2020 window (see data/README.md)
- [ ] Move the pipeline to FRED's official API with a free key: FRED's CDN now refuses the graph-download endpoint from cloud containers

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

v1 simplifications to revisit in calibration: the tail impact persists for the whole round; an awarded bond's coupon equals the stop-out (bought at par); a bank's awards are booked AFS.

Left for phase 4: the server builds each auction round's agent market state from the episode's analyst panel and tags.

## Phase 6: content and prep kit

- [ ] Analyst toolkit: unblinded practice-window data, analyst-panel statistics, and the sandbox engine functions for backtesting
- [ ] One-page release-reaction note per practice window for fundamental players
- [ ] Episode packs: briefings, FOMC redlines, debrief cards, agent biases, auction rounds
