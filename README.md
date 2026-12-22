# Stop-Out

A facilitator-led Treasury and equity trading game for 5 to 1,000 players, run in person or remotely around one shared host monitor. Players join as a team or solo and are assigned a small, mid, or large fund ($5M to $1B). A team splits its fund among its members; a solo player runs the whole fund. Before the event, the facilitator plans every round from curated historical episodes, custom real dates, or fictional markets, starting from a preset and adjusting its parameters. Funds trade against hidden, rules-driven market agents, with real dates hidden. Funds are scored on risk-adjusted excess return against their mandate and on how well calibrated their yield forecasts are.

**Status:** phases 0 to 7 of 0 to 9 are done (phase 3 reruns on curated episodes once phase 8 builds them); data gathering is the last build phase (see [docs/ROADMAP.md](docs/ROADMAP.md)). The repository, CI, episode data pipeline, game engine, calibration, and session server are built. The server runs rooms of 5 to 1,000 players from a session plan with an event log in SQLite, and a full session played by bots over real sockets passes headless, including a server restart mid-session. The clients (player phone, shared monitor, spectator view, facilitator console, and plan editor) are built and pass a full browser walkthrough. The desk prep kit (rules, fund cards, glossary, seven worked examples, and an offline sandbox) builds to one HTML file, and writer templates are ready for briefings, FOMC redlines, and debrief cards. Phase 7 (testing and hardening) ran 1,000 bots and 50 spectators against one server with a crash mid-round and lost no locks; see [docs/TESTING.md](docs/TESTING.md). Phase 8 (data gathering) comes next. The full game design is in the shared design spec: [Stop-Out: Game Design Spec](https://claude.ai/artifact/2QjkGqc7zLxyutMdHuRNLQ), with engine mechanics in its [Engine spec tab](https://claude.ai/artifact/2QjkGqc7zLxyutMdHuRNLQ#2ae9412c-4394). Screen mockups are in [Stop-Out Screen Mockups](https://claude.ai/artifact/2TAvXw4j64N63stD9ECHpz). Both are private until shared by their owner; see [docs/README.md](docs/README.md).

## Getting started

Requirements: Node 22.18 or later (the server runs TypeScript directly and uses the built-in `node:sqlite`), pnpm 10 (`corepack enable`), and Python 3.11 or later. The data pipeline uses only the Python standard library.

```bash
pnpm install
```

```bash
pnpm typecheck && pnpm test
```

```bash
pnpm test:data
```

Run the session server, or play a full session headless with bots:

```bash
pnpm --filter @stop-out/server start
```

```bash
pnpm --filter @stop-out/server headless -- --players=60 --rounds=6
```

Build the clients, then start the server; it serves them from `apps/web/dist`:

```bash
pnpm --filter @stop-out/web build
```

For client work, run the server and `pnpm --filter @stop-out/web dev` together; Vite proxies the API and sockets to port 8080. A full session in a real browser (one phone, the monitor, and the console, with 29 bots) runs with:

```bash
pnpm --filter @stop-out/web walkthrough
```

It saves a screenshot of every screen to the folder given as its argument and exits nonzero on any failure. The server's protocol and settings are in [apps/server/README.md](apps/server/README.md); the clients are described in [apps/web/README.md](apps/web/README.md).

Build the desk prep kit, a single HTML file players open from disk with no network, or practice on the command line:

```bash
pnpm --filter @stop-out/prep build
```

```bash
pnpm --filter @stop-out/prep sandbox -- --role pension --window selloff --w30 1.2 --w2 0.3
```

The kit lands at `apps/prep/dist/Stop_Out-Desk_Prep_Kit.html`; see [apps/prep/README.md](apps/prep/README.md). Writers fill the templates in [packages/content/templates](packages/content/templates/README.md).

Build the episode data from FRED, then check it:

```bash
python3 data/build_episodes.py
```

```bash
python3 data/validate_episodes.py
```

Built files land in `data/episodes/` and are not committed until the data licensing check is done. See [data/README.md](data/README.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Session at a glance

| Item | Default |
| --- | --- |
| Players | 5 to 1,000 |
| Entry | Team of 2 to 5 players, or solo |
| Fund sizes | Small $5–25M, Mid $50–150M, Large $250M–$1B (drawn by the server) |
| Desk roles | Macro fund, Bank treasury, Pension (LDI), Balanced 60/40 |
| Rounds | Set by the facilitator's plan, 3 to 12. The standard plan is 8 (6 for groups under 13) drawn from 9 curated episodes, dates hidden |
| Round length | About 7 minutes in person, about 8 minutes remote |
| Formats | In person, remote, or hybrid, all around one shared host monitor |
| Market agents | About 27 hidden, rules-driven auction bidders, plus hidden house funds |

### Session formats

| Item | In person | Remote |
| --- | --- | --- |
| Shared monitor | Projector or TV running the host view | Facilitator screen-shares the host view in the group's own call (Zoom, Discord, or any room they choose); a read-only spectator link is the backup |
| Joining | QR code and room code on the monitor | Room code posted in the call chat |
| Team discussion | Teams sit together, apart from other teams | Everyone stays in one shared call, with no breakout rooms; teams talk however they prefer, such as a private chat |
| Timers | Default | Huddle and trading window each +30s |
| Copy-timing monitor | ≤ 10s, ≥ 3 rounds | ≤ 20s, ≥ 2 rounds |

### Scaling

| Players | Funds (typical) | Rounds | Roles in play | House funds | Auctions |
| --- | --- | --- | --- | --- | --- |
| 5–12 | 3–8, mostly solo | 6 | Macro fund, Balanced 60/40 | Added until there are 8 funds, hidden | 2 |
| 13–40 | 6–15 | 8 | 3–4 | Added until there are 8 funds, hidden | 3 |
| 41–100 | 12–30 | 8 | All 4 | 3, hidden | 3 |
| 101–300 | 30–100 | 8 | All 4 | 3, hidden | 3 |
| 301–1,000 | 100–350 | 8 | All 4 | 3, hidden | 3 |

Round and auction counts are the standard plan's; a custom plan sets its own.

**Above 100 players** the game is the same, but running it changes:

- **Shared monitor:** in person, a projector in one room. Remote sessions this large need a webinar or livestream (Zoom Webinar, a YouTube or Twitch stream, or a Discord Stage) rather than a meeting; the spectator link carries the host view either way.
- **Host view:** shows the top 20 and the distribution of returns; each phone shows its own fund's rank and percentile.
- **Facilitation:** a lead facilitator plus moderators. Moderators approve the roster in bulk and triage the flag queue; only the lead can sanction or confirm awards.
- **Joining:** self-registration with the room code. Above 100 players the roster is approved in bulk with spot checks.
- **Venue network:** 1,000 phones can saturate venue Wi-Fi. The player client is kept small and resumes after a dropped connection; only the server's clock decides what made the lock.
- **Auctions:** non-competitive bids together fill at most 30% of the offering, prorated, so competitive bids still set the price.
- **Surveillance:** pairwise monitors compare every pair of funds, so chance matches grow with the square of the fund count. Each pairwise monitor therefore also tests whether a pair's matches are too consistent to be chance, at a false-flag budget of 0.1 per monitor per session. In simulation this holds false flags at 0.15 per session or fewer from 12 to 1,000 players (see [docs/CALIBRATION.md](docs/CALIBRATION.md)).

### Round loop

1. **Briefing (60s):** the round's release (FOMC redline, CPI table, payrolls, auction results; the facilitator writes it for custom and fictional rounds), ending with 15 seconds in which every player privately submits their own 10y forecast.
2. **Desk huddle (60s):** teams discuss and solo players plan. On a team, the desk head (a role that rotates each round) may move up to 20% of fund capital between members. In auction rounds, a 60-second sealed bidding window follows, and the results are shown before trading opens.
3. **Trading window (120s):** each player sets weights for their capital. Positions are hidden from other funds.
4. **Forecast (30s):** the desk head submits the fund's 80% interval for the 10y yield, after the team has seen every member's locked forecast and their median. Solo players submit their own.
5. **Lock and resolve:** the server locks inputs, plays the curve move, and posts P&L.
6. **Debrief (90s):** aggregate positioning is shown first, then the debrief card; the facilitator leads the discussion.

---

## Session plans

The facilitator sets up every round before the event, then runs it. A plan has three layers:

1. **Preset:** a named starting point for the parameters: Standard, Calm market, Stress, Auction focus, or Teaching.
2. **User-defined parameters:** any value the preset sets can be changed within bounds: trading costs and liquidity, repo spreads, auction size and difficulty, the tail impact κ, tier and role mixes, fund size bands, house funds, leaderboard rounds, timers, and surveillance thresholds.
3. **Rounds:** each round has its own market and settings:
   - **Market:** a curated episode (with a written briefing pack), custom real dates (built by the data pipeline), a fictional market, or an uploaded path (CSV of daily yields, VIX, and equity).
   - **Fictional markets** are generated from the facilitator's inputs: the starting curve, the shift by tenor at the end, optional waypoints along the way, daily noise, the VIX start, peak, and end, and the equity path. The start and end are hit exactly; noise is seeded, so the window is the same every time.
   - **Settings:** whether the round has an auction (with its own offering, demand, and κ), agent bias tags, a forced bank run, trading-cost overrides, whether real data is blinded, and the facilitator's own briefing.

Some rules are locked so scores stay comparable across sessions and the prep kit's worked examples stay true: the score weights and every penalty, the drawdown stop and blow-up rules, initial margin, role mandates and τ, team size, and the 5 to 1,000 player range.

Before the event, the plan is checked. Errors block it: values out of bounds, mixes that do not add to 100%, a missing episode, real dates overlapping a reserved practice window, or an unusable fictional spec. Warnings are shown and may be accepted: custom parameters outside the calibrated presets, a round with no written briefing, thin auction demand, real data shown unblinded, and fictional paths unlike any real market (40bp daily moves in the 10y, for example). The resolved plan is written into the session's first logged event, so replay and the export show exactly what was run.

## Funds and capital

Players choose to join a team or play solo. By default, the server draws each fund's **tier** and **role** at random against quotas when registration closes; the recommended tier mix is 40% small, 40% mid, and 20% large, and the facilitator may change it for any session. The facilitator can override the draw for any fund, setting its role and tier, and the draw fills the rest. Overrides are made only after registration closes and are written to the event log. A team divides its fund equally among its members. Capital persists across rounds, and a player who does not submit keeps the prior round's positions.

| Tier | Fund size | Per member, team of 5 | Repo spread over bills | Auction access | Trading impact |
| --- | --- | --- | --- | --- | --- |
| Small | $10M | $2M | +75bp | Competitive through a dealer (indirect), or non-competitive ≤ $10M | Lowest |
| Mid | $100M | $20M | +40bp | Competitive as a direct bidder, or non-competitive ≤ $10M | Moderate |
| Large | $500M | $100M | +15bp | Competitive only, as a primary dealer with a bidding obligation | Highest |

### Instruments

| Instrument | Funding | DV01 per $100M of position (approx.) | Half-spread h |
| --- | --- | --- | --- |
| Cash / T-bills | Residual | ~$0 | 0 |
| 2y Treasury | Funded | ~$19k | 0.5bp |
| 10y Treasury | Funded | ~$85k | 1.5bp |
| 30y Treasury | Funded | ~$165k | 3.0bp |
| S&P 500 futures | Margin | n.m. | 0.5bp |
| 2s10s steepener | Margin, DV01-matched | 10% weight = $5k per leg per $100M of capital | 1.0bp |

Negative cash is repo borrowing at the bill rate plus the tier's spread. Bonds are constant-maturity and rolled each round:

$$r \approx y_0\,\Delta t - D_{\text{mod}}\,\Delta y + \tfrac{1}{2}\,C\,(\Delta y)^2$$

Trading cost uses the square-root impact law, with $Q$ the notional traded this round, $V$ the liquidity per round ($2B default), and $\eta = 10$bp:

$$\text{cost}_{\text{bp}} = h\,m_r + \eta \sqrt{\frac{Q\,m_r}{V}}, \qquad m_r = \min\!\big(4,\; \max(1,\; \text{VIX}_r / 20)\big)$$

In calm markets ($m = 1$), a large fund buying $500M of 10s pays about 6.5bp, and a small fund buying $10M pays about 2.2bp. The stress multiplier $m$ makes trading realistically expensive in a panic, up to 4× at a VIX of 80.

**Collateral pool:** a fund's capital buys its bonds outright, and bonds owned outright are pledged to its hedge: they post no margin and are never called. Long bonds beyond capital are financed in repo (the longest maturity first) and short positions are borrowed; both post a haircut of 1% (2y), 2% (10y), or 4% (30y) when VIX is 20 or below, rising in proportion to VIX up to four times those rates. S&P futures need 8% of notional and each steepener leg 2%. All of this margin comes from the fund's buffer: cash not spent on bonds plus 2y notes it owns outright. A levered fund therefore decides how much buffer to keep, as pension funds do. The phone blocks a book whose buffer cannot cover its margin and shows how many basis points of yield move the buffer absorbs.

**Drawdown stop** (checked on round-end marks): a position whose return against its benchmark ends a round $4\tau$ below its peak (24% macro, 4% bank, 7% pension, 5% balanced) can deploy only half its capital the next round, and the fund loses 20 points. The app calls this the drawdown stop so it is not confused with the auction stop-out yield. It is measured on each share's active return index, which compounds the share's return less the benchmark's, so losses the mandate forces on a player do not trigger it and capital moves between members cannot reset or dodge it. That position is a team member's share, or a solo player's whole fund. On a team, the freed half goes to the desk head.

### Role limits (as a share of capital)

| Role | Share of funds | Benchmark | Limits | Role event | Risk budget τ |
| --- | --- | --- | --- | --- | --- |
| Macro fund | 30% | Cash | Gross ≤ 500%, DV01 ≤ $300k per $100M, equity ±200% | None | 6.0% |
| Bank treasury | 20% | 70% 2y / 30% 10y | Long-only bonds ≤ 100%, no equity, DV01 ≤ $100k per $100M; AFS or HTM accounting | Deposit run: chance rises with hidden HTM losses; 20% withdrawn | 1.0% |
| Pension (LDI) | 20% | Liability (30y-like) | Bonds ≤ 150% via repo, equity ≤ 50% | Collateral call at the window's worst point on bonds held beyond capital; a shortfall beyond the cash and 2y buffer forces a sale | 1.75% |
| Balanced 60/40 | 30% | 60% S&P / 40% 10y | Long-only, ±20pp per weight | None | 1.25% |

The phone client enforces limits as the player types, and the server validates them again at lock.

---

## Scoring

Each fund's score is out of 1,000 points and built from percentile ranks rather than raw P&L, so an all-in bet cannot win the session on luck. Teams and solo players share one leaderboard. Hidden house funds count in every percentile rank but never appear on it; the leaderboard shows points and order among human funds only, and the rules tell players they are ranked against the whole market. Fund size does not enter the score.

The leaderboard is shown after rounds 3 and 6 (rounds 2 and 4 in a six-round session) and at the final reveal, not after every round, so trailing funds have less reason to swing for the fences late.

| Component | Points |
| --- | --- |
| Round performance (rank of normalized excess return, each round) | 500 |
| Risk-adjusted game return (rank of shrunk information ratio) | 300 |
| Forecast calibration (rank of 80% interval score, each round) | 200 |
| Penalties: drawdown stop −20 each; margin shortfall −20 to −60, scaled by the window's peak VIX; blow-up −100 | −20 to −100 |

Normalized excess return, its round-by-round percentile, and round points:

$$\tilde{e}_{i,r} = \frac{R_{i,r} - B_{\text{role},r}}{\tau_{\text{role}}\sqrt{\Delta t_r / 0.25}}, \qquad p_{i,r} = \frac{N - k_{i,r}}{N - 1}, \qquad A_i = 62.5 \sum_{r=1}^{8} p_{i,r}$$

Shrunk information ratio, with floor $s_0 = 0.25$:

$$\mathrm{IR}^{*}_i = \frac{\bar{\tilde{e}}_i}{\sqrt{s_i^{2} + s_0^{2}}}$$

Interval score for the 10y forecast, with $\alpha = 0.2$, in basis points (lower is better):

$$\mathrm{IS} = (u - l) + \frac{2}{\alpha}(l - x)\,\mathbf{1}\{x < l\} + \frac{2}{\alpha}(x - u)\,\mathbf{1}\{x > u\}$$

**Individual forecasts** are submitted privately in the last 15 seconds of the briefing and lock before the huddle, so members' views stay independent. When the huddle opens, the whole team sees every member's locked range and the median; the only honor rule is not saying a number aloud during the entry window. They do not enter the fund's score; they feed Top PM and Best Forecaster, and the debrief compares each desk head's call with the median of the team's members.

A six-round session scales round points to 500 / 6 per round and forecast points to 200 / 6 per round.

**Awards:** Fund of the Session, Best Fund per role, Best Fund per size tier, Best Solo, Top PM (team members, scored out of 1,000 on member-level A and B plus their individual forecasts, revealed at the end), and Best Forecaster (individual forecasts, all players). House funds are not eligible. A dollar P&L table is shown at the end for realism and is not scored. Prizes carry real value, so awards are confirmed only after the facilitator clears every open flag, and the event log is kept until prizes are paid.

---

## Auctions

Three rounds (two under 13 players) include a 10y auction: a 60-second sealed bidding window right after the huddle, with results shown before trading opens. Bids clear at a single price.

- The offering is 20% of total player fund capital, with a $500M minimum.
- Each fund bids **competitively or non-competitively** in an auction, never both (the actual Treasury rule).
- **Non-competitive:** size only, up to $10M, filled in full at the stop-out before any competitive bid. Open to small and mid funds; large funds must bid competitively.
- **Competitive:** up to 3 bids of yield (to 0.1bp) and size, open to every tier. Small funds bid through a dealer and count as indirect, mid funds bid directly, and large funds bid as primary dealers.
- Large funds must bid for at least their pro-rata share within 3bp of the when-issued (WI) yield. If no large human fund exists, a house dealer agent carries the obligation.
- Bid sizes are checked against limits as if fully filled.
- Market agents supply most of the demand.
- Non-competitive bids fill first. Competitive bids fill from the lowest yield up; everyone pays the stop-out, and bids at the stop-out are prorated.
- No bidder is awarded more than 35% of the offering.
- The secondary 10y moves by $\kappa \times \text{tail}$, with $\kappa = 0.5$.
- Awarded bonds land in the fund before trading opens, bought at par at the stop-out and valued at the secondary 10y. Because the secondary moves only half the tail, a tailed auction gives winners an immediate gain. Kept bonds carry no trading cost; selling them costs the usual spread and impact.
- The desk head assigns the fund's award across members; without an assignment it is split pro rata by capital. An assignment that breaks a member's limits is rejected.

The host shows only the aggregate results a real auction release shows: high yield, WI, tail, bid-to-cover, allotted at high, and the dealer, direct, indirect, and non-competitive shares.

---

## Market agents

Agents are rules-driven: each is a short set of fixed rules plus a seeded random draw. No AI is involved. Players never see agent counts, parameters, or individual bids.

| Agent | Auction class | Default count | Base behavior | Biases |
| --- | --- | --- | --- | --- |
| Foreign official | Indirect | 4 | Large, price-insensitive bids within ±0.5bp of WI | Size ×0.6 in tariff or sanctions episodes; ×1.2 in a flight to quality |
| Foreign private | Indirect | 6 | Bid more when the 10y is above its 1-year average | Falls when the dollar drops more than 3% in a round |
| Domestic real money | Direct | 7 | Value buyers after selloffs | ×1.3 after a selloff of 40bp or more; quarter-end boost |
| Hedge funds | Direct | 7 | Follow the trend | ×0.4 and 1–2bp wider when VIX > 35 |
| House dealer | Dealer | 3 | Bid WI +1 to +3bp to absorb the remainder; three bidders because the 35% cap binds each | Widen with VIX |

Bid rules for agent $j$ of type $k$. Here $z_r$ is the market state: last round's 10y change, the 10y against its 1-year average, the 2s10s slope, VIX, and the dollar's change. $b_{k,r}$ is the scheduled bias for that episode's auction:

$$Q_j = \bar{Q}_k \exp\!\left(\beta_k^{\top} z_r + b_{k,r} + s\,\zeta - \tfrac{s^2}{2} + \sigma_k \varepsilon_j\right), \qquad y_j = y_{\text{WI}} + \mu_k + \gamma_k^{\top} z_r - g\,\zeta + \nu_k u_j$$

$\zeta$ is the auction's tone: one standard normal draw shared by every non-dealer agent, so some auctions go well and some badly, as real ones do ($s = 0.3$, $g = 1$bp). Dealers do not take the shock.

Phase 3 calibration set non-dealer demand to about 0.9× the offering in total and the agents together to about 1.95×. In simulated sessions from 12 to 1,000 players, bid-to-cover averages 2.2 to 2.7 and the tail averages +0.6 to +0.9bp with a standard deviation near 1bp (see [docs/CALIBRATION.md](docs/CALIBRATION.md)).

**House funds** are a second kind of hidden agent. They trade the same instruments as players and count in the rankings, but never appear on the leaderboard, cannot win awards, and are left out of the crowd-positioning chart. Each follows one fixed strategy with noise: hugging its benchmark, following the trend in the 10y, or harvesting carry. Sessions under 41 players add them until there are 8 funds; larger sessions add 3.

Agent parameters and seeds stay on the server and are written to the event log, so every auction can be replayed exactly. The facilitator's end-of-session export shows who bought each auction.

---

## Analysis and fairness

Both fundamental and quantitative analysts can play with their own analysis:

- **Fundamental:** the full release in its real format, with consensus and the prior print, plus the window length and curve shape.
- **Quantitative:** an analyst panel at every briefing with trailing 20- and 60-day realized volatility and 20-day change for the 2y and 10y, the 10y against its 1-year average, the S&P 20-day return and volatility, the prior VIX close, and the trading days in the window. Players may bring their own models, backtested beforehand on the prep kit's unblinded practice windows.

**Blinding.** Every yield shown and priced is shifted by a hidden per-episode offset $o$ of 50 to 150bp in either direction, logged and revealed at the end:

$$o \sim \mathrm{Uniform}\big([-150, -50] \cup [50, 150]\big), \qquad o \ge 5 - \min y_{3m}, \qquad y' = y + o$$

Changes, spreads, curve shape, and durations are unchanged; only carry moves slightly. The analyst panel uses only changes and volatilities, so the offset leaves it unchanged and it cannot fingerprint a date. Own calculators, spreadsheets, and models are allowed on on-screen information; outside market data and news are not, and the attestation says so.

## Market integrity

Coordination within a fund is teamwork. Coordination between funds, including between a solo player and a team, is what the integrity rules address. The design makes collusion unprofitable first and detects it second.

**Design controls**

- Bounded rank-based scoring and split awards remove the payoff from mirror bets between funds.
- Tier and role are drawn, or set by the facilitator, only after registration closes, so no pact made before the game can rely on known mandates.
- Hidden, randomly biased agent demand makes coordinated auction bidding unreliable.
- Hidden house funds mean no group can work out from the leaderboard what rank a pact would secure.
- Positions, bids, and forecasts are hidden until lock. Only aggregate positioning is shown afterward.
- There are no trades between players or funds.
- Each device holds one player token and each roster name one token. The facilitator approves the roster and any device change.
- Resolution data is never sent to clients before lock.
- Every player confirms an attestation on joining.

**Surveillance monitors** (rule-based, run at every lock, flag to the facilitator):

| Monitor | v1 threshold | Action |
| --- | --- | --- |
| Mirror pair | Risk-vector cosine ≤ −0.8, both funds ≥ 70% of limits, in ≥ 3 rounds, and too consistent to be chance | Review; forfeit round points |
| Auction cluster | In an auction with up to 15 bidding funds: ≥ 3 funds within 0.5bp of each other and ≥ 2bp above WI, and unlikely by chance. Across a session: funds bidding within 0.1bp of each other, ≥ 2bp above WI, in auction after auction | Review; void awards |
| Copy timing | Active positions (position minus benchmark) with cos ≥ 0.99 and sizes within 5%. In person: ≤ 10s, ≥ 3 rounds. Remote: ≤ 20s, ≥ 2 rounds. Too consistent to be chance | Warning |
| Account integrity | Token on two devices, device tied to two players, or one roster name on two funds | Block; review |

The risk vector is DV01 by tenor and equity exposure, measured per $100M of capital and divided by role limits, so funds of every size compare fairly.

"Too consistent to be chance" is a test, not a feel. If B acts independently of A, B is no more likely to match A than any other eligible fund is, so each round's chance of an A-B match is estimated from how often A and B match everyone else. A pair is flagged only if its run of matches across rounds is less likely than the false-flag budget divided by the number of pairs tested. Funds that match many others by habit, such as benchmark huggers or everyone following the same signal, are not flagged for it; a pair that matches only each other, round after round, is. The enforcement ladder is flag, private warning, forfeit of round points, then disqualification from awards. A person makes every sanction decision.

---

## Architecture

```
 Phones (players)   Shared monitor (host)   Spectator links   Laptop (facilitator)
        \                   |                    |                 /
         \               WebSocket (read-only for spectators)     /
          +-------------------- Game server ---------------------+
              |            |            |            |
         Round engine   Agents      Scoring    Surveillance
              \            |            |            /
                 Append-only event log (SQLite)
                               |
                  Episode data (JSON, prebuilt)
```

- **Server (built):** Node 22, TypeScript run directly by Node, Fastify and Socket.IO. A single process with session state in memory. It is authoritative for phases, timers, prices, locks, limits, and agent bids, and pushes each screen a full view of what it may see. See [apps/server/README.md](apps/server/README.md).
- **Agents:** pure functions of (market state, scheduled bias, seeded draw). They run server-side only.
- **Event log (built):** every join, allocation, bid (human and agent), forecast, lock, flag, and sanction is appended to SQLite (`node:sqlite`). Rooms are rebuilt from the log after a restart, and scores and flags are pure functions of it, so any disputed result can be recomputed exactly.
- **Clients (built):** player (phone), host (shared monitor), spectator (read-only copy of the host view for remote viewers), facilitator console, and plan editor, in one Vite and Preact app split by route. Plain CSS design tokens, hand-built SVG charts, no UI component kit. Live limit and margin checks call the same engine functions the server uses. See [apps/web/README.md](apps/web/README.md).
- **Data:** a build-time Python script pulls FRED series into `data/episodes/*.json`. Nothing calls an external API during a session.
- **Hosting:** one instance in a region near the players; 1,000 players and their spectators fit in one process (2 vCPU and 4GB of memory as a starting point; the phase 7 load test peaked at about 350MB of memory with 1,000 bots and 50 spectators). Players join through a QR code or a 6-character room code.

### FRED series

`DGS3MO`, `DGS2`, `DGS5`, `DGS10`, `DGS30` (nominal curve), `DFII10` (10y real), `T10YIE` (10y breakeven), `DFF` (fed funds), `VIXCLS`, `DTWEXBGS` (broad dollar), `SP500`. FRED's `SP500` covers only about the last 10 years and has licensing limits. The 1994 and 2008 episodes need a separate equity total-return source.

---

## Repository layout

Folders marked *planned* arrive in later phases.

```
stop_out/
├── README.md
├── CONTRIBUTING.md
├── config/
│   └── session_default.yaml   # every tunable parameter
├── data/
│   ├── episode_windows.json   # 9 game episodes and 5 reserved practice windows
│   ├── build_episodes.py      # FRED -> data/episodes/<id>.json
│   ├── validate_episodes.py   # schema check and data-gap report
│   ├── tests/
│   └── episodes/              # built locally, not committed
├── packages/
│   ├── content/               # player-facing text: rules sheet, fund cards, glossary, briefing markup
│   │   ├── src/               # rules (numbers read from the engine), cards, glossary, redline diff
│   │   ├── scripts/           # redline: diff two FOMC statements into briefing markup
│   │   └── templates/         # writer templates: briefings, FOMC redline, debrief card
│   └── engine/                # pure game logic (TypeScript)
│       ├── src/pricing/       # exact repricing, instrument returns, trading costs
│       ├── src/risk/          # margin, drawdown stop, blow-up and relaunch
│       ├── src/roles/         # mandates, benchmarks, pension and bank events
│       ├── src/round/         # round resolution for funds and banks
│       ├── src/auctions/      # bid rules, clearing, tail impact, awards
│       ├── src/agents/        # market agents and hidden house funds
│       ├── src/scoring/       # interval score, percentile ranks, round points, IR*
│       ├── src/surveillance/  # the four monitors and the chance test that scales them
│       ├── src/session/       # event log, reducer, replay, roster draw, desk heads
│       ├── src/scenario/      # session plans, presets, fictional markets, CSV upload
│       ├── src/sim/           # bots, regimes, headless sessions, calibration, preflight
│       ├── scripts/           # calibration report
│       └── test/
├── apps/
│   ├── web/                   # clients: phone, monitor, spectator, console, plan editor
│   │   ├── src/player/        # phone screens, one per phase
│   │   ├── src/host/          # shared monitor and spectator view
│   │   ├── src/console/       # facilitator console
│   │   ├── src/plan/          # session plan editor
│   │   ├── src/lib/           # socket hook, formats, live risk checks
│   │   ├── scripts/           # browser walkthrough of a full session
│   │   └── test/
│   ├── prep/                  # desk prep kit: one offline HTML file and a command-line sandbox
│   │   ├── src/               # worked examples, sandbox, practice windows, page
│   │   ├── scripts/           # single-file build, sandbox CLI, examples printer, offline check
│   │   └── test/
│   └── server/                # session server
│       ├── src/room.ts        # one room: phases, timers, commands, recovery
│       ├── src/views.ts       # what each screen may see
│       ├── src/server.ts      # HTTP routes, sockets, view pushes, client files
│       ├── src/exports.ts     # results and auction CSV exports
│       ├── src/store.ts       # SQLite event log
│       ├── scripts/           # bot client and the headless session
│       └── test/
└── docs/
    ├── README.md              # links to the spec and mockups
    ├── ROADMAP.md             # phases and exit criteria
    ├── TESTING.md             # test suites, load test, and the device checklist
    └── CALIBRATION.md         # phase 3 method, results, and open decisions
```

## Configuration

All tunable parameters live in one file so facilitators can adjust a session without touching code.

```yaml
session:
  format: in_person            # in_person | remote | hybrid
  rounds: auto                 # auto = 6 under 13 players, else 8
  episodes: shuffle
  hide_dates: true
  team_size: { min: 2, max: 5 }
  allow_solo: true

funds:
  assignment: draw             # draw | choose
  size_draw: log_uniform       # within the tier band, rounded to $1M
  facilitator_overrides: true  # set role and tier per fund after registration closes; logged
  tiers:
    small: { aum_band_usd: [5_000_000, 25_000_000],      repo_spread_bp: 75, auction: [competitive_indirect, noncompetitive] }
    mid:   { aum_band_usd: [50_000_000, 150_000_000],    repo_spread_bp: 40, auction: [competitive_direct, noncompetitive] }
    large: { aum_band_usd: [250_000_000, 1_000_000_000], repo_spread_bp: 15, auction: [competitive_dealer] }
  tier_mix: { small: 0.40, mid: 0.40, large: 0.20 }   # recommended; facilitator may change
  role_mix: { macro: 0.30, bank: 0.20, pension: 0.20, balanced: 0.30 }

timers_seconds:
  briefing: 45
  private_forecast: 15         # each player, before the huddle
  huddle: 60                   # +30 when remote
  trading: 120                 # +30 when remote
  forecast: 30                 # desk head enters the fund forecast
  debrief: 90

trading_costs:
  impact_eta_bp: 10
  liquidity_per_round_usd: 2_000_000_000
  half_spread_bp: { ust2y: 0.5, ust10y: 1.5, ust30y: 3.0, spx_fut: 0.5, steepener: 1.0 }
  stress_multiplier: { vix_base: 20, cap: 4 }
  forced_sale_cost_multiple: 3

risk:
  drawdown_stop_tau_multiple: 4 # on the active return index, checked on round-end marks
  drawdown_stop_capital_cut: 0.50
  initial_margin: { spx_fut: 0.08, steepener_leg: 0.02 }
  repo_haircuts: { ust2y: 0.01, ust10y: 0.02, ust30y: 0.04 }   # at VIX <= 20; scaled by the stress multiplier
  margin_buffer: cash_and_outright_2y   # longs beyond capital and shorts post haircuts from it
  margin_check: worst_point     # daily path inside the window
  margin_shortfall_penalty: { base: 20, vix_base: 20, max_multiple: 3 }
  blow_up: { fund_drawdown: 0.35, penalty: 100, relaunch_seed: 0.25, retier: true }
  tau_window_scaling: sqrt      # tau * sqrt(dt / 0.25)
  desk_head_realloc_max: 0.20

scoring:
  weights: { rounds: 500, risk_adjusted: 300, forecast: 200 }
  penalty_per_drawdown_stop: 20
  ir_floor_s0: 0.25
  forecast_alpha: 0.20
  tau: { macro: 0.060, bank: 0.010, pension: 0.0175, balanced: 0.0125 }   # ~55% of each role's capacity
  house_funds: { visible: false, min_entries: 8, large_session_count: 3 }
  leaderboard_after_rounds: auto   # auto = [3, 6] for 8 rounds, [2, 4] for 6; always shown at the end

auction:
  count: auto                  # auto = 2 under 13 players, else 3
  offering_share_of_aum: 0.20
  offering_min_usd: 500_000_000
  award_cap: 0.35
  dealer_obligation_bp: 3
  noncompetitive_max_usd: 10_000_000
  tail_impact_kappa: 0.5

agents:
  target_cover_multiple: 1.6
  counts: { foreign_official: 4, foreign_private: 6, real_money: 7, hedge_fund: 7, house_dealer: 3 }
  seed: random                 # stored in the event log, never sent to clients

blinding:
  curve_offset_bp: [50, 150]   # hidden per-episode shift, either sign; revealed at the end
  min_shifted_bill_bp: 5       # offsets that push the 3m bill below 0.05% are not drawn
  vix_rounding: 1              # VIX shown as a whole number
  sp500_indexed: true          # S&P shown as 100 at each window start

analyst_panel:
  show_window_length: true
  lookback_days: [20, 60]      # realized vol and changes from data before the window only

surveillance:
  false_flag_budget: 0.10      # expected false flags per monitor per session
  mirror:  { cosine_max: -0.80, limit_use_min: 0.70, rounds_min: 3 }
  auction: { cluster_bp: 0.5, above_wi_bp: 2.0, funds_min: 3 }
  copy:
    in_person: { seconds_max: 10, cosine_min: 0.99, rounds_min: 3, norm_min: 0.06, size_tolerance: 0.05 }
    remote:    { seconds_max: 20, cosine_min: 0.99, rounds_min: 2, norm_min: 0.06, size_tolerance: 0.05 }
```

Auction agents and surveillance thresholds were calibrated in phase 3 with the simulation harness (`pnpm --filter @stop-out/engine calibrate`) against these targets, on fictional windows until real data arrives in phase 8. Results, methods, and open questions are in [docs/CALIBRATION.md](docs/CALIBRATION.md).

- auction bid-to-cover between 2.2 and 2.8, mean tail between −0.5 and +1bp
- false flags at most 0.5 per session at every size; planted colluders caught at least 80% of the time
- a bot right on direction 65% of the time beats a random bot by at least 0.1 in mean final percentile; maximum-risk coin-flippers average below the median

---

## Roadmap

| Phase | Scope |
| --- | --- |
| v1 | 5 to 1,000 players; session plans (presets, user-defined parameters, and per-round markets: curated, custom real dates, fictional, or uploaded); in-person, remote, and hybrid; team (2–5) or solo entry; 3 fund tiers; 4 roles; auctions with agents; hidden house funds; scoring; 4 monitors; desk prep kit; CSV export |
| v2 | Round 0 practice round, mid-window headline interrupts, season table across sessions |
| v3 | Sandbox mode with an FOMC team and a factor-model market |

## Engine mechanics (summary)

The full specification, with every formula, is in the Engine spec tab.

**Returns.** Bonds are bought at par each round and repriced exactly at the end (remaining maturity $n - \Delta t$, yield interpolated linearly from the ending curve), which captures carry, roll-down, duration, and convexity together:

$$r_n = \frac{P\big(c,\; n - \Delta t,\; y_1(n - \Delta t)\big) + 100\,c\,\Delta t}{100} - 1, \qquad c = y_{n,0}$$

S&P futures earn total return minus the bill rate. The steepener (both legs financed in repo at $\rho$) pays the curve change plus carry:

$$\text{P\&L}_{\text{st}} = \text{DV01}_{\text{leg}} \times 10^{4} \left[ (\Delta y_{10} - \Delta y_{2}) + \Delta t \left( \frac{y_{2,0} - \rho}{D_2} - \frac{y_{10,0} - \rho}{D_{10}} \right) \right], \qquad \text{DV01}_{\text{leg}} = 5 \times 10^{-4}\, w\, K$$

Negative cash pays the bill rate plus the tier's repo spread. Trading cost is charged on the change from the drifted starting position.

**Risk budget by window length.** $\tau_{\text{role},r} = \tau_{\text{role}}\sqrt{\Delta t_r / 0.25}$, so a 7-day window and a 9-month window carry equal weight.

**Margin calls** (pooled at the fund level; checked at each window's worst point from the daily path). Capital buys long bonds outright; longs beyond capital, $N^{\text{repo}}_i$, are financed in repo from the 30y down, and shorts $N^{\text{short}}_i$ are borrowed. The buffer at the open is free cash plus outright 2y notes at their repo value, less haircuts and initial margin:

$$B = C_{\text{free}} + \big(1 - h_2(\text{VIX}_0)\big)N^{\text{out}}_2 - \sum_i h_i(\text{VIX}_0)\big(N^{\text{repo}}_i + N^{\text{short}}_i\big) - \text{IM}, \qquad h_i(\text{VIX}) = h_i^0 \cdot m(\text{VIX})$$

with $h^0 = 1\%, 2\%, 4\%$ for the 2y, 10y, and 30y and $m$ the stress multiplier. Short-sale proceeds stay with the lender and are not part of $C_{\text{free}}$. The call on day $t$ is

$$M_t = \max\!\big(0, -\text{P\&L}^{\text{fut}}_t\big) + \max\!\Big(0, -\sum_i \tfrac{N^{\text{repo}}_i}{N^{\text{long}}_i}\,\text{P\&L}^{\text{long}}_{i,t} - \sum_i \text{P\&L}^{\text{short}}_{i,t}\Big) + \Delta H_t + \Delta C_t$$

where $\Delta H_t$ is the rise in haircuts since the open and $\Delta C_t$ the fall in the 2y collateral's value, each counted only when positive. $M$ is the largest $M_t$ in the window. Selling an outright bond raises its value; closing a financed or short position releases its haircut at the window's peak VIX. If $M \le B$, the call is met with no penalty. If $M > B$, the engine closes futures and the steepener, then sells bonds from the longest maturity down, at worst-point prices with triple costs, and the fund loses

$$20 \cdot \min\!\big(3,\; \max(1,\; \text{VIX}^{\max}_r / 20)\big) \text{ points}$$

The phone shows the buffer's capacity before submission, as the parallel move in yields (in the direction that hurts the book) it absorbs at today's VIX, next to a stress test of the cash needed under yields ±25bp × $m$ with the S&P −5% × $m$.

**Bank deposit run.** Bond purchases are tagged AFS (marked to market) or HTM (accrued, not sellable voluntarily). The bank is scored on book return. Each round, a run happens with

$$p_{\text{run}} = \min\!\Big(0.50,\; 0.05 + 2\max\!\big(0, -U/K\big)\Big)$$

where $U$ is the unrealized HTM loss; a run is certain in the 2023 episode. A run withdraws 20% of capital, paid from cash, then AFS, then HTM, which realizes losses. All HTM is marked to market at the final reveal.

**Pension.** Liabilities have duration 16 and convexity 350 on the 30y yield, and excess return is asset return minus liability return. Bonds held beyond capital are repo-financed and post margin under the collateral pool rule, which is how the 2022 UK pension collateral spiral works in the game. Liabilities are discounted on Treasuries in v1; a corporate credit spread waits for a licensed data source (v2).

**Fund blow-up and relaunch.** A fund blows up if its fund-level return index ends a round 35% or more below its peak, or if a margin shortfall exceeds what it could raise by selling everything at worst-point prices. Positions are liquidated at worst-point prices with triple costs, investors redeem the rest, and the same players relaunch next round as Fund II with 25% of the original starting capital and the same mandate. The tier is recalculated from the new size. The blow-up round counts at its actual return, the fund loses 100 points, and Fund II is scored normally from the next round. Players are never eliminated, blown-up funds stay award-eligible, and the shared monitor reports the liquidation without naming the fund until the final reveal.

**Desk head rotation.** Each team gets a random order when registration closes and cycles through it, as evenly as the round count allows. The desk head moves capital, enters the fund forecast, submits auction bids, assigns awarded bonds, and sets a bank's AFS or HTM tag. If the desk head is absent, the next member in the order takes the round.

**Dropouts and late joins.** No fund leaves the rankings. Drafts autosave and the lock uses the last valid draft. A team member who misses 2 rounds in a row returns their capital to the desk head pool. A solo fund that misses 2 rounds stays ranked but loses award eligibility. Late joins are allowed until round 1 locks.

**Ties.** Ranks inside a component share the average rank. Awards are decided by fewer penalty events (blow-ups first, then margin shortfalls, then drawdown stops), then higher B, then higher forecast points, then smaller maximum drawdown, then a seeded, logged draw.

**Facilitator console.** Setup, roster approval, the draw and overrides, phase controls, submission counts (never content), auction book review, the flag queue with required notes, reveal and award confirmation (locked while any flag is open), exports, and recovery by replaying the event log. Positions are visible to the facilitator only after each lock.

**Data handling.** The game stores display names (first name and last initial), device tokens, and in-game actions, and no email or phone number. There are no third-party scripts. The event log is kept until prizes are paid plus 30 days, then anonymized.

## Fund cards

Each fund gets a card at assignment with five parts: its fund details (filled in by the server), its job, how it is judged, its limits and rules, and what usually goes wrong for that type of fund. Cards contain no historical references, so they cannot hint at the episodes. The bank card describes the deposit-run mechanism (more hidden HTM losses make a run more likely) without the formula. Full draft text is in the Engine spec tab.

## Implementation notes

- **Vary fund sizes within each tier** instead of using three fixed amounts. Suggested starting point: draw each fund's size log-uniformly within its tier band (small $5–25M, mid $50–150M, large $250M–$1B), rounded to $1M. The tier still sets repo spread and auction access, trading impact scales with the exact size through $\sqrt{Q/V}$, and scoring is unaffected because it uses returns.

## Future notes

- **Second decision point in long windows.** v1 allows one rebalance per round. Later, windows longer than about three months get a mid-window checkpoint with a headline and an optional rebalance; margin is checked on each half of the path.
- **Reasonable information asymmetry.** v1 gives everyone the same information. A later version may add small asymmetries that exist in the real market, provided each one is structural, small relative to skill, disclosed in the rules, and detectable if shared. The leading candidate is a coarse auction-demand read for primary dealers 15 seconds before bids close.

## Before the first live session

These are deferred but required:

- Episode packs for all 9 episodes: confirmed dates and values, human-written briefings and debrief cards, FOMC redlines, scheduled agent biases, and auction rounds.
- An equity data source for 1994, 2008, and 2013, and a licensing check on FRED and S&P data (the last phase; see docs/ROADMAP.md).
- A load test at 1,000 players plus spectators, a 5–10 person pilot, and a hosting choice.
- The desk prep kit (glossary, seven worked examples including how to avoid penalties, and the offline sandbox), sent to players at least a week before the session. Its practice windows (Jun–Dec 2004, Aug 2011, Nov 2016, Q4 2018, Q1 2021) are permanently reserved and never used as game episodes.

## License

The code is released under the [MIT License](LICENSE). The license covers this repository's code and text only. Market data built by the pipeline (Treasury yields, the S&P 500, the VIX) stays under its providers' terms and is not committed.

## Content rules

People write all briefing and debrief text. Use real document formats and desk shorthand. Do not use generated narration, emoji, gradients, or "key takeaways" panels. Fed and BLS releases are public domain and may be quoted directly.
