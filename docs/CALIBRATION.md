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

and the stop fires when $A_r$ ends a round more than $3\tau$ below its running peak: 18% macro, 6% bank, 9% pension, 4.5% balanced. The blow-up rule (35% on total return) is unchanged.

**Result.** 30 sessions of 60 players, every fund holding its benchmark, and the full calibration batch:

| | Before | After |
|---|---|---|
| Benchmark holders stopped, pension | 33% | 0% |
| Benchmark holders stopped, balanced | 12% | 0% |
| Gamblers stopped (member-rounds) | 12% | 12% |
| Momentum and random bots stopped | 9 to 10% | 3 to 5% |
| Informed bots stopped | 7% | 3% |

The stop now falls on reckless risk and leaves the mandate alone.

Tuning $\tau$, $s_0$, $\kappa$, and $\eta$ is the next step, now that both rules are settled.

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

All results below use the collateral pool and the active-return drawdown stop.

### Auctions (honest sessions)

| Players | Auctions | Bid-to-cover | Tail, mean ± sd (bp) | Tail p10 to p90 (bp) | Player share | Agents alone |
|---|---|---|---|---|---|---|
| 12 | 160 | 2.23 | 0.92 ± 1.07 | −0.6 to 2.0 | 8% | 1.96x |
| 30 | 90 | 2.41 | 0.89 ± 1.09 | −0.9 to 2.0 | 13% | 1.95x |
| 60 | 90 | 2.54 | 0.80 ± 0.93 | −0.5 to 1.8 | 16% | 1.94x |
| 100 | 60 | 2.61 | 0.86 ± 0.75 | −0.3 to 1.8 | 15% | 1.94x |
| 300 | 24 | 2.66 | 0.96 ± 0.65 | 0.2 to 1.6 | 20% | 1.93x |
| 1,000 | 12 | 2.71 | 0.46 ± 1.01 | −1.2 to 1.5 | 16% | 2.00x |

Before calibration, tails averaged +1.4bp with a standard deviation of 0.3bp: every auction tailed by about the same amount, because non-dealer agents covered only 60% of the offering and the stop-out landed in the dealers' range every time. Two changes fixed it. Base non-dealer demand rose to about 0.9× the offering, and a shared auction tone now moves all non-dealers together (log-size $\sigma = 0.3$, 1bp of yield per $\sigma$), so some auctions stop through and some tail. The facilitator's `agentDemandScale` remains relative to this calibrated base, so the presets keep their meaning.

The upper tail is capped near 2.5bp because the house dealers absorb the remainder at 1 to 3bp. Sharper tails need a plan to lower agent demand (the Stress and Auction focus presets do).

### Surveillance

False flags are counted in honest sessions; detection in planted sessions.

| Players | Sessions | False flags per session | Mirror pairs caught | Copy pairs caught | Auction rings caught | Seconds per session |
|---|---|---|---|---|---|---|
| 12 | 80 | 0.00 | 80/80 | 80/80 | 17/80 | 0.1 |
| 30 | 30 | 0.00 | 30/30 | 26/30 | 8/30 | 0.2 |
| 60 | 30 | 0.10 | 30/30 | 30/30 | 3/30 | 0.5 |
| 100 | 20 | 0.05 | 20/20 | 19/20 | 1/20 | 0.6 |
| 300 | 8 | 0.00 | 8/8 | 6/8 | 0/8 | 1.9 |
| 1,000 | 4 | 0.50 | 4/4 | 4/4 | 0/4 | 7.5 |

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
| Informed | 1,014 | 0.65 | 3% | 0% |
| Carry | 747 | 0.53 | 1% | 1% |
| Passive | 956 | 0.50 | 0% | 0% |
| Momentum | 771 | 0.45 | 5% | 1% |
| Random | 996 | 0.43 | 5% | 1% |
| Gambler | 470 | 0.37 | 15% | 12% |

Skill shows: a bot that is right on direction 65% of the time beats a random bot by 0.17 to 0.33 in mean final percentile from 30 players up. At 12 players the edge is smaller and noisy: 0.05 in this batch, and 0.06 to 0.19 (mean about 0.11) across four other seed sets of 80 sessions. Six-round sessions give luck more room, and a levered informed bot now holds part of its bet in 2y notes as a buffer. Maximum-risk coin-flippers average well below the median (0.31 to 0.43) and draw most of the drawdown stops and margin shortfalls.

### Targets

| Target | Result |
|---|---|
| Bid-to-cover 2.2 to 2.8 | Met at every size (2.23 to 2.71) |
| Mean tail −0.5 to +1bp | Met at every size (+0.46 to +0.96) |
| False flags at most 0.5 per session | Met at every size (0 to 0.10, and 0.50 at 1,000 players: two flags in four sessions; six further sessions gave one flag) |
| Planted mirror pairs caught at least 80% | Met (100%) |
| Planted copy pairs caught at least 80% | Met at every size but 300 (6 of 8, a small sample) |
| Planted auction rings caught at least 80% | Not met (0% to 27%) |
| Informed beats random by 0.1 or more | Met from 30 players up; 0.05 at 12 players in this batch (see above) |
| Gamblers below the median | Met at every size |

The copy-pair miss at 300 players and the edge at 12 players move from run to run with the random draws; they come from small samples rather than a systematic gap. The 12-player and 1,000-player batches were enlarged to 80 and 4 sessions for this reason. The auction-ring miss is systematic.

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
