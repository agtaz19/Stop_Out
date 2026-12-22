# Calibration (phase 3)

This document records how Stop-Out's tunable parameters were set, what the simulations showed, and which questions are still open. Calibration runs on fictional market windows until phase 8 builds the curated episodes; it will be rerun on them then.

Rerun the report with:

```bash
pnpm --filter @stop-out/engine calibrate
```

The run is deterministic: the same code gives the same tables. It takes about three minutes.

## Rule changes from calibration

The simulations found two problems in locked rules. Both recommendations were adopted.

### 1. Repo margin: bonds are financed at a haircut

**Finding.** Under the original rule, a fund that borrowed in repo to hold more bonds than its capital had no liquidity buffer, so any loss at any point in the window was a shortfall. One-round probes over 240 fictional windows:

| Book | Calm | Selloff | Rally | Stress | Inflation scare | Whipsaw |
|---|---|---|---|---|---|---|
| Pension, 30y at 120% (repo 20%) | 95% | 100% | 85% | 95% | 100% | 83% |
| Macro, 10y at 110% (repo 10%) | 93% | 100% | 75% | 93% | 100% | 85% |
| Macro, 10y at 200% (repo 100%) | 93% | 100% | 75% | 93% | 100% | 85% |
| Macro, 10y short 200% | 0% | 0% | 0% | 0% | 0% | 0% |
| Pension, 30y at 100% (no repo) | 0% | 0% | 0% | 0% | 0% | 0% |

The share of windows ending in a shortfall did not depend on how much leverage was used, only on whether any was, and short positions were never called. The cause was the buffer definition: cash is $1 - w_{2} - w_{10} - w_{30}$, so a levered long position had negative cash and no buffer by construction.

**First fix: the whole book in repo.** The first replacement financed the whole bond book in repo at a haircut and let the fund keep its cash, so the buffer was capital less haircuts. Within the mandates' leverage limits no bond book was ever called, because the fund kept nearly all its capital as cash. Raising the pension's bond limit did not help: at 300% to 500% of capital the 35% blow-up rule fired in selloffs long before the buffer ran out. Under that accounting a margin call on a levered bond fund is a solvency event, and the blow-up rule always comes first.

**Rule adopted: a collateral pool.** Capital buys long bonds outright. Long bonds beyond capital are financed in repo, the longest maturity first, and short positions are borrowed in reverse repo; both post a haircut. Bonds owned outright are pledged to the fund's hedge and post no margin. The buffer is the fund's liquid collateral, cash not spent on bonds plus unencumbered 2y notes at their repo value, less haircuts and initial margin:

$$B = C_{\text{free}} + (1 - h_{2}(\text{VIX}_0))\,N^{\text{out}}_{2} - \sum_i h_i(\text{VIX}_0)\big(N^{\text{repo}}_i + N^{\text{short}}_i\big) - \text{IM}, \qquad h_i(\text{VIX}) = h_i^0\, m(\text{VIX})$$

with $h^0$ = 1% (2y), 2% (10y), and 4% (30y), and $m$ the trading-cost stress multiplier ($\text{VIX}/20$, between 1 and 4). On each day of the path the fund is called for the futures loss, the loss on the financed and short book, the rise in haircuts, and any fall in the 2y collateral's value; the largest call is tested against $B$:

$$M_t = \max(0, -L^{\text{fut}}_t) + \max\Big(0, -\sum_i \tfrac{N^{\text{repo}}_i}{N^{\text{long}}_i} L^{\text{long}}_{i,t} - \sum_i L^{\text{short}}_{i,t}\Big) + \Delta H_t + \Delta C_t$$

where $\Delta H_t$ is the rise in haircuts since the open and $\Delta C_t$ the fall in the 2y collateral's value, each counted only when positive.

On a shortfall the engine closes futures and the steepener, then sells bonds from the longest maturity down; selling an outright bond raises its value, and closing a financed or short position releases its haircut. The phone blocks a book whose buffer is negative at the open and shows how many basis points of yield move the buffer absorbs. A levered player therefore chooses a buffer, as pension funds do: the UK regulator has asked LDI funds to hold one for about 250bp since 2022. The haircuts are a plan parameter within 0 to 20% per tenor; the structure is locked.

**Result.** One-round probes over the same 240 windows. The buffer column is the parallel move the buffer absorbs; the "50bp" and "100bp" books overshoot because bots add 2y notes in steps of 2% of capital.

| Book | 2y / 30y / 10y | Buffer (bp) | Calm | Selloff | Rally | Stress | Inflation scare | Whipsaw |
|---|---|---|---|---|---|---|---|---|
| Pension, 30y 100% | 0 / 100% / 0 | unlimited | 0% | 0% | 0% | 0% | 0% | 0% |
| Pension, 150%, no buffer (blocked by the phone) | 0 / 150% / 0 | 0 | 100% | 100% | 100% | 100% | 100% | 100% |
| Pension, 150%, thin buffer | 8% / 142% / 0 | 75 | 0% | 38% | 0% | 65% | 3% | 33% |
| Pension, 150%, moderate buffer | 12% / 138% / 0 | 123 | 0% | 3% | 0% | 15% | 0% | 0% |
| Pension, 150%, 250bp buffer | 24% / 126% / 0 | 264 | 0% | 0% | 0% | 0% | 0% | 0% |
| Macro, 10y 330% | 28% / 0 / 330% | 108 | 0% | 3% | 0% | 25% | 0% | 0% |
| Macro, 30y short 160% | 0 / −160% / 0 | 376 | 0% | 0% | 0% | 0% | 0% | 0% |
| Macro, S&P futures 300% | 0 / 0 / 0 | n/a | 0% | 0% | 0% | 68% | 0% | 0% |

Calls now depend on how much leverage a fund runs against how much buffer it keeps, never fall on bonds owned outright, and land in selloffs and stress, where real funds meet them. In full sessions (bots size buffers from 80 to 250bp, gamblers from 20 to 70bp), gamblers are called in 12% of fund-rounds, carry, momentum, and random bots in about 1%, and passive and informed bots almost never; by role, about 4% of macro and 3% of pension fund-rounds.

### 2. Drawdown stop: measured on active return

**Finding.** The stop fired when a member's total-return index ended a round 10% below its peak. Funds holding their benchmark all session were stopped in 33% of member-rounds (pension) and 12% (balanced), while bank and macro funds were never stopped.

**Rule adopted.** Each member carries an active return index that compounds the member's return less the benchmark's,

$$A_r = A_{r-1}\,(1 + R_r - R^{\text{bench}}_r),$$

and the stop fires when $A_r$ ends a round more than a multiple of $\tau$ below its running peak. The multiple was $3$ when the rule was adopted and became $4$ when $\tau$ was tuned (section 3): 24% macro, 4% bank, 7% pension, 5% balanced. The blow-up rule (35% on total return) is unchanged.

**Result** at $3\tau$ with the original $\tau$. 30 sessions of 60 players, every fund holding its benchmark, and the full calibration batch:

| | Before | After |
|---|---|---|
| Benchmark holders stopped, pension | 33% | 0% |
| Benchmark holders stopped, balanced | 12% | 0% |
| Gamblers stopped (member-rounds) | 12% | 12% |
| Momentum and random bots stopped | 9 to 10% | 3 to 5% |
| Informed bots stopped | 7% | 3% |

The stop now falls on reckless risk and leaves the mandate alone.

### 3. Parameter tuning: $\tau$, $s_0$, $\kappa$, $\eta$

**$\tau$: set from each role's capacity.** Each round ranks every fund on $(R - B)/\tau_{\text{role}}$, so $\tau$ decides how the roles share the top of the table. The original values (6%, 2%, 3%, 1.5%) were guesses. The test: the active risk of the largest duration bet each role's limits allow, over 400 synthetic windows weighted like the session mix, quarterly-scaled.

| Role | Largest bet within limits | Capacity (active sd) | Old $\tau$ | New $\tau$ | New $\tau$ / capacity | Stop at $4\tau$ |
|---|---|---|---|---|---|---|
| Macro | 330% 10y, 6% 2y buffer | 10.8% | 6.0% | 6.0% | 0.56 | 24% |
| Bank | 100% 10y | 1.85% | 2.0% | 1.0% | 0.54 | 4% |
| Pension | 146% 30y, 4% 2y buffer | 3.1% | 3.0% | 1.75% | 0.56 | 7% |
| Balanced | 40% equity, 60% 10y, 20% 30y | 2.35% | 1.5% | 1.25% | 0.53 | 5% |

The old values gave a bank about one fifth of a macro fund's room, measured in $\tau$, and a pension almost all of it. The new values are about 55% of capacity in every role, so a player who uses the same share of the role's room scores the same, whatever the role. Macro is unchanged.

Bots measured this the other way round: the share of each role's active bots in the top decile of a round (40 sessions of 60 players; an even share is about 14%).

| | Macro | Bank | Pension | Balanced |
|---|---|---|---|---|
| Old $\tau$ | 23% | 3% | 14% | 13% |
| New $\tau$, bank bot fixed | 17% | 11% | 17% | 10% |

The remaining spread reflects how hard each bot type leans on its role's room (pension bots go to the 150% limit; balanced bots use about 40% of theirs), not $\tau$. Matching $\tau$ to bot behavior would fit the scores to the bots, so the capacity rule stands. The test also found a bot fault: a bank bot betting on higher yields tried to short its 10y and was shrunk back to its benchmark, so bank bots used under a fifth of their room. Banks now move 10s into 2s instead.

**Drawdown stop: $4\tau$.** With smaller $\tau$ for three roles, the $3\tau$ stop tightened (bank 6% to 3%, pension 9% to 5.25%) and became noise: in 30 sessions of 60 players, about 30% of informed funds were stopped at least once in every role, and balanced gamblers were stopped no more often than balanced informed funds. At $4\tau$:

| Funds stopped at least once per session | Informed, $3\tau$ | Informed, $4\tau$ | Gambler, $3\tau$ | Gambler, $4\tau$ |
|---|---|---|---|---|
| Macro | 29% | 17% | 95% | 91% |
| Bank | 30% | 25% | 72% | 56% |
| Pension | 33% | 29% | 73% | 67% |
| Balanced | 30% | 9% | 26% | 17% |

Pooled over the calibration batch, the stop now falls on 3% of informed member-rounds and 16% of gamblers'. The penalty frequencies otherwise sit where intended: margin shortfalls at 0% to 1% for every strategy but gamblers (13%), and blow-ups rare.

**$s_0$: kept at 0.25.** The floor in $\mathrm{IR}^{*} = \bar e / \sqrt{s^2 + s_0^2}$ was swept from 0 to 1.5 (30 sessions of 60 players, risk-adjusted percentile only):

| $s_0$ | 0 | 0.1 | 0.25 | 0.5 | 1.0 | 1.5 |
|---|---|---|---|---|---|---|
| Informed minus random | 0.147 | 0.153 | 0.155 | 0.157 | 0.168 | 0.171 |

The gain from a higher floor is small, and it comes from turning $\mathrm{IR}^{*}$ into the mean excess return, which the round points already rank: at $s_0 = 1.5$, component B would mostly repeat component A. The median fund's spread of normalized excess return is 0.6 to 1.0, so 0.25 binds only on funds that barely move off their benchmark, which is its job. At 0 a fund sitting exactly on its benchmark divides zero by zero.

**$\eta$ and $\kappa$: kept at 10bp and 0.5.** The question for both is whether they tilt the game by fund size. Mean final percentile by tier, 20 sessions of 100 players:

| | Small | Mid | Large |
|---|---|---|---|
| $\eta = 0$ | 0.49 | 0.51 | 0.51 |
| $\eta = 5$ | 0.49 | 0.51 | 0.50 |
| $\eta = 10$ | 0.50 | 0.51 | 0.50 |
| $\eta = 20$ | 0.51 | 0.50 | 0.49 |

At 10bp the tiers sit within 0.01 of each other; at 20bp large funds start to pay for their size. A $1B fund that moves its whole capital through the 10y pays $\eta\sqrt{Q/V} = 10\sqrt{0.5} \approx 7$bp on that notional in impact, before the half-spread. $\kappa$ from 0.25 to 1 left every tier within 0.01 of where it sat at 0.5, so it stays at 0.5: it sets how far an auction moves the round's market (half a basis point per basis point of tail), not who wins. Both remain facilitator settings within bounds (the presets use 5 to 15bp and 0.4 to 0.7).

## Method

**Markets.** Six regimes of fictional windows, each drawn at random within its shape: calm, selloff, rally (with a curve steepening), stress (a funding scare in the long end, then a rally), inflation scare (bear flattening), and whipsaw (a sharp move that reverses). Starting curves range from 1.5% to 6% with slopes from −80bp to +200bp; windows run 40 to 90 trading days. A standard session draws its rounds from them with weights of 25% calm, 20% whipsaw, 15% each for selloff, rally, and inflation scare, and 10% stress.

**Players.** Bots with one of six strategies, mixed 20% passive, 15% momentum, 15% carry, 20% random, 20% informed, and 10% gambler:

- *Passive* holds the role's benchmark.
- *Momentum* tilts duration with last round's 10y move; *carry* owns duration when the curve slopes up.
- *Random* picks a tilt at random.
- *Informed* is told the round's 10y direction and is right 65% of the time, standing in for a skilled player.
- *Gambler* takes maximum risk on a coin flip.

Each member adds a style of its own (small independent bets in the instruments the role allows), so two bots with the same strategy do not hold identical books. Every target is scaled back until it fits the mandate, and a levered book moves weight into 2y notes until its buffer covers the bot's chosen move. 60% of players join teams of 2 to 5. Bots submit mostly in the last fifth of the trading timer, as people do, and bid in auctions by tier: large funds meet their dealer obligation, and small funds often bid non-competitively.

**Sessions.** Each simulated session runs through the same engine functions the server uses: registration, house funds, auctions with agents, round resolution, scoring, and the surveillance monitors. Bots act independently, so any flag on a fund that was not planted is a false flag.

**Colluders.** Separate sessions plant one of each: a mirror pair (two macro funds, one holding a large bond book across tenors and the other its exact negative, every round), a copy pair (one fund copying another's allocation 2 to 8 seconds after it), and an auction ring (three large funds bidding the same high yield, 2.2 to 3.5bp above when-issued, with up to 10% of the offering each, in every auction).

## Results

All results below use the collateral pool, the active-return drawdown stop at $4\tau$, and the tuned $\tau$.

### Auctions (honest sessions)

| Players | Auctions | Bid-to-cover | Tail, mean ± sd (bp) | Tail p10 to p90 (bp) | Player share | Agents alone |
|---|---|---|---|---|---|---|
| 12 | 160 | 2.23 | 0.92 ± 1.07 | −0.6 to 2.0 | 8% | 1.96x |
| 30 | 90 | 2.37 | 0.90 ± 1.10 | −0.9 to 2.1 | 14% | 1.95x |
| 60 | 90 | 2.51 | 0.80 ± 0.92 | −0.5 to 1.8 | 16% | 1.94x |
| 100 | 60 | 2.57 | 0.83 ± 0.72 | −0.3 to 1.7 | 16% | 1.94x |
| 300 | 24 | 2.62 | 0.93 ± 0.64 | 0.2 to 1.7 | 19% | 1.93x |
| 1,000 | 36 | 2.71 | 0.57 ± 1.00 | −0.9 to 1.7 | 16% | 2.01x |

Before calibration, tails averaged +1.4bp with a standard deviation of 0.3bp: every auction tailed by about the same amount, because non-dealer agents covered only 60% of the offering and the stop-out landed in the dealers' range every time. Two changes fixed it. Base non-dealer demand rose to about 0.9× the offering, and a shared auction tone now moves all non-dealers together (log-size $\sigma = 0.3$, 1bp of yield per $\sigma$), so some auctions stop through and some tail. The facilitator's `agentDemandScale` remains relative to this calibrated base, so the presets keep their meaning.

The upper tail is capped near 2.5bp because the house dealers absorb the remainder at 1 to 3bp. Sharper tails need a plan to lower agent demand (the Stress and Auction focus presets do).

### Surveillance

False flags are counted in honest sessions; detection in planted sessions.

| Players | Sessions | False flags per session | Mirror pairs caught | Copy pairs caught | Auction rings caught | Seconds per session |
|---|---|---|---|---|---|---|
| 12 | 80 | 0.00 | 80/80 | 80/80 | 17/80 | 0.1 |
| 30 | 30 | 0.07 | 30/30 | 30/30 | 9/30 | 0.2 |
| 60 | 30 | 0.27 | 30/30 | 30/30 | 6/30 | 0.3 |
| 100 | 20 | 0.00 | 20/20 | 20/20 | 2/20 | 0.5 |
| 300 | 8 | 0.00 | 8/8 | 8/8 | 0/8 | 1.6 |
| 1,000 | 12 | 0.50 | 12/12 | 12/12 | 0/12 | 6.1 |

Before calibration, the fixed thresholds raised 15 false flags in a first 60-player session and more than 200 in a 300-player one, nearly all from copy timing: funds holding their benchmark, or following the same signal, looked like copies of each other.

What changed:

- **A chance test on every pairwise monitor.** If fund B acts independently of fund A, B is no more likely to match A than any other eligible fund is. So the chance of an A-B match in a round is estimated from how often each matches everyone else, leaving out their match with each other:

  $$p_{AB} = \frac{\tfrac12 (c_A + c_B) + \tfrac12}{n - 1}$$

  where $c_A$ counts the funds other than B that A matched and $n$ is the number of eligible funds. Across rounds the pair's match count is a sum of independent Bernoulli draws; the pair is flagged when its tail probability is below $\alpha$ divided by the number of pairs tested ($\alpha = 0.1$, the false-flag budget per monitor). The fixed thresholds stay as a floor. A first version used the degree-corrected null from network analysis, $d_A d_B / 2m$; it failed because a colluding pair that matches only itself gets a chance of one half per round, so it was replaced.
- **Copy timing on active positions.** Positions are compared after subtracting the benchmark, positions with almost no active risk are skipped, the cosine floor rose from 0.95 to 0.99, sizes must agree within 5%, and the window narrowed to 10 seconds in person and 20 remote. In a role with one or two instruments (bank), every fund tilting the same way has the same direction; only a copier also has the same size.
- **Auction collusion checked two ways.** A single auction is tested for a crowded cluster only when 15 or fewer funds bid. Above that, the crowd near the stop-out produces clusters by chance whatever test is used. Across the session, pairs of funds that bid within 0.1bp of each other, 2bp above when-issued, auction after auction, are tested with the same chance test.
- **When-issued quoted to 0.1bp,** like the bids, so bids are measured against the same grid.

### Balance by strategy (honest sessions, all sizes pooled)

| Strategy | Funds | Mean final percentile | Drawdown stops (member-rounds) | Margin shortfalls (fund-rounds) |
|---|---|---|---|---|
| Informed | 1,686 | 0.65 | 3% | 0% |
| Passive | 1,596 | 0.52 | 0% | 0% |
| Carry | 1,214 | 0.51 | 1% | 1% |
| Momentum | 1,214 | 0.45 | 4% | 1% |
| Random | 1,625 | 0.44 | 4% | 1% |
| Gambler | 813 | 0.35 | 16% | 13% |

Skill shows: a bot that is right on direction 65% of the time beats a random bot by 0.19 to 0.29 in mean final percentile from 30 players up. At 12 players the edge is smaller and noisy: 0.08 in this batch, and 0.06 to 0.19 (mean about 0.11) across four other seed sets of 80 sessions before tuning. Six-round sessions give luck more room, and a levered informed bot now holds part of its bet in 2y notes as a buffer. Maximum-risk coin-flippers average well below the median (0.30 to 0.39 by size) and draw most of the drawdown stops and margin shortfalls.

### Targets

| Target | Result |
|---|---|
| Bid-to-cover 2.2 to 2.8 | Met at every size (2.23 to 2.71) |
| Mean tail −0.5 to +1bp | Met at every size (+0.57 to +0.93) |
| False flags at most 0.5 per session | Met at every size (0 to 0.27, and 0.50 at 1,000 players over 12 sessions) |
| Planted mirror pairs caught at least 80% | Met (100%) |
| Planted copy pairs caught at least 80% | Met at every size (100%) |
| Planted auction rings caught at least 80% | Not met (0% to 27%) |
| Informed beats random by 0.1 or more | Met from 30 players up; 0.08 at 12 players (see above) |
| Gamblers below the median | Met at every size |

The edge at 12 players and the false-flag rate at 1,000 move from run to run with the random draws; they come from small samples rather than a systematic gap. The 12-player and 1,000-player batches were enlarged to 80 and 12 sessions for this reason. The auction-ring miss is systematic.

## Limits

- **Bots are not people.** Every threshold that depends on how alike independent positions are (copy timing above all) rests on how varied the bots' books are. Rerun with logged positions from the pilot (phase 9) and adjust.
- **Auction rings are hard to see in the bids.** Three funds bidding together in two or three auctions are indistinguishable from the crowd near the stop-out once more than about 15 funds bid. The defenses that remain are the 35% award cap on each bidder, the hidden agent demand that makes a ring's outcome unpredictable, the account-integrity monitor, and the facilitator's review of any auction that tails by 2bp or more. Reading a ring from bids would need either more auctions per session or awards aggregated across funds known to be related.
- **Fictional regimes.** The regimes are shaped like families of real episodes but are not real. Phase 8 reruns everything on the curated episodes.

## Preflight

`preflight(plan, { players })` rehearses a facilitator's plan with bots (12 sessions by default) and returns per-round penalty shares, auction statistics, and plain-language warnings:

- a round where more than 25% of players hit the drawdown stop;
- a round where more than 30% of funds fall short on margin, or more than 5% blow up;
- an auction expected to tail by more than 2.5bp or stop through by more than 2bp, or with bid-to-cover below 2;
- thresholds expected to raise more than 0.5 false flags per session.

The server (phase 4) runs it when a plan is saved, and the plan editor (phase 5) shows the warnings next to the plan check.
