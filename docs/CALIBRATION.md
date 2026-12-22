# Calibration (phase 3)

This document records how Stop-Out's tunable parameters were set, what the simulations showed, and which questions are still open. Calibration runs on fictional market windows until phase 8 builds the curated episodes; it will be rerun on them then.

Rerun the report with:

```bash
pnpm --filter @stop-out/engine calibrate
```

The run is deterministic: the same code gives the same tables. It takes about two minutes.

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

**Rule adopted.** A fund repos its whole bond book, long or short, and keeps the cash. Its buffer is capital less the haircuts and initial margin:

$$B = K\Big(1 - \sum_{i} h_i(\text{VIX}_0)\,\lvert w_i\rvert\Big) - \text{IM}, \qquad h_i(\text{VIX}) = h_i^0\, m(\text{VIX})$$

with $h^0$ = 1% (2y), 2% (10y), and 4% (30y), and $m$ the trading-cost stress multiplier ($\text{VIX}/20$, between 1 and 4). The call on each day of the path is the futures loss, the bond loss, and the rise in haircuts since the open; the largest is tested against the buffer:

$$M = \max(0, -L_{\text{fut}}) + \max(0, -L_{\text{bonds}}) + K \sum_i \big(h_i(\text{VIX}_t) - h_i(\text{VIX}_0)\big)\lvert w_i \rvert$$

Closing a position releases its margin (initial margin, or the haircut at the window's peak VIX). The haircuts are a plan parameter within 0 to 20% per tenor; the structure is locked.

**Result.** The same probes, rerun:

| Book | Calm | Selloff | Rally | Stress | Inflation scare | Whipsaw |
|---|---|---|---|---|---|---|
| Pension, 30y at 150% (the limit) | 0% | 0% | 0% | 0% | 0% | 0% |
| Macro, 10y at 330% (the DV01 limit) | 0% | 0% | 0% | 0% | 0% | 0% |
| Macro, 30y short 160% (the DV01 limit) | 0% | 0% | 0% | 0% | 0% | 0% |
| Macro, S&P futures 100% | 0% | 0% | 0% | 0% | 0% | 0% |
| Macro, S&P futures 300% | 0% | 0% | 0% | 68% | 0% | 0% |

Leverage is no longer penalized for being used, and long and short books are treated alike. The rule now goes further than the recommendation predicted: within the mandates' leverage limits, a bond book is never called, because the fund keeps nearly all its capital as cash and no window moves yields far enough to exhaust it. Margin calls now come only from large futures positions in stress. This matches how repo works at these leverage levels (real margin spirals, such as the 2022 UK pension crisis, ran at several times the leverage the game allows), but it means the margin penalty rarely fires. See the open question below.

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

### Open question: should margin calls reach bond leverage?

As the game stands, the margin penalty applies to futures in stress and almost nothing else, and the bots never triggered it in a full session. The recommendation is to accept this for now and recheck on the curated episodes in phase 8, whose real stress windows (March 2020, September 2022) carry larger VIX spikes and faster moves than the fictional regimes. If margin pressure on leveraged pensions is wanted as a teaching point, the realistic route is to raise the pension's bond limit (for example to 300%, as LDI funds ran in 2022) rather than to inflate haircuts beyond market levels.

Tuning $\tau$, $s_0$, $\kappa$, and $\eta$ follows once this is settled.

## Method

**Markets.** Six regimes of fictional windows, each drawn at random within its shape: calm, selloff, rally (with a curve steepening), stress (a funding scare in the long end, then a rally), inflation scare (bear flattening), and whipsaw (a sharp move that reverses). Starting curves range from 1.5% to 6% with slopes from −80bp to +200bp; windows run 40 to 90 trading days. A standard session draws its rounds from them with weights of 25% calm, 20% whipsaw, 15% each for selloff, rally, and inflation scare, and 10% stress.

**Players.** Bots with one of six strategies, mixed 20% passive, 15% momentum, 15% carry, 20% random, 20% informed, and 10% gambler:

- *Passive* holds the role's benchmark.
- *Momentum* tilts duration with last round's 10y move; *carry* owns duration when the curve slopes up.
- *Random* picks a tilt at random.
- *Informed* is told the round's 10y direction and is right 65% of the time, standing in for a skilled player.
- *Gambler* takes maximum risk on a coin flip.

Each member adds a style of its own (small independent bets in the instruments the role allows), so two bots with the same strategy do not hold identical books. Every target is scaled back until it fits the mandate. 60% of players join teams of 2 to 5. Bots submit mostly in the last fifth of the trading timer, as people do, and bid in auctions by tier: large funds meet their dealer obligation, and small funds often bid non-competitively.

**Sessions.** Each simulated session runs through the same engine functions the server uses: registration, house funds, auctions with agents, round resolution, scoring, and the surveillance monitors. Bots act independently, so any flag on a fund that was not planted is a false flag.

**Colluders.** Separate sessions plant one of each: a mirror pair (two macro funds, one holding a large bond book across tenors and the other its exact negative, every round), a copy pair (one fund copying another's allocation 2 to 8 seconds after it), and an auction ring (three large funds bidding the same high yield, 2.2 to 3.5bp above when-issued, with up to 10% of the offering each, in every auction).

## Results

All results below use the revised margin and drawdown-stop rules.

### Auctions (honest sessions)

| Players | Auctions | Bid-to-cover | Tail, mean ± sd (bp) | Tail p10 to p90 (bp) | Player share | Agents alone |
|---|---|---|---|---|---|---|
| 12 | 80 | 2.22 | 0.92 ± 1.11 | −0.6 to 2.2 | 8% | 1.97x |
| 30 | 90 | 2.41 | 0.84 ± 1.06 | −0.9 to 1.8 | 14% | 1.95x |
| 60 | 90 | 2.60 | 0.76 ± 0.91 | −0.5 to 1.7 | 18% | 1.94x |
| 100 | 60 | 2.68 | 0.82 ± 0.69 | −0.3 to 1.6 | 17% | 1.94x |
| 300 | 24 | 2.74 | 0.88 ± 0.63 | 0.2 to 1.6 | 21% | 1.93x |
| 1,000 | 6 | 2.75 | 0.53 ± 1.12 | −1.5 to 1.5 | 20% | 1.96x |

Before calibration, tails averaged +1.4bp with a standard deviation of 0.3bp: every auction tailed by about the same amount, because non-dealer agents covered only 60% of the offering and the stop-out landed in the dealers' range every time. Two changes fixed it. Base non-dealer demand rose to about 0.9× the offering, and a shared auction tone now moves all non-dealers together (log-size $\sigma = 0.3$, 1bp of yield per $\sigma$), so some auctions stop through and some tail. The facilitator's `agentDemandScale` remains relative to this calibrated base, so the presets keep their meaning.

The upper tail is capped near 2.5bp because the house dealers absorb the remainder at 1 to 3bp. Sharper tails need a plan to lower agent demand (the Stress and Auction focus presets do).

### Surveillance

False flags are counted in honest sessions; detection in planted sessions.

| Players | Sessions | False flags per session | Mirror pairs caught | Copy pairs caught | Auction rings caught | Seconds per session |
|---|---|---|---|---|---|---|
| 12 | 40 | 0.00 | 40/40 | 40/40 | 7/40 | 0.1 |
| 30 | 30 | 0.00 | 30/30 | 27/30 | 8/30 | 0.2 |
| 60 | 30 | 0.17 | 30/30 | 27/30 | 3/30 | 0.3 |
| 100 | 20 | 0.15 | 20/20 | 18/20 | 0/20 | 0.5 |
| 300 | 8 | 0.00 | 8/8 | 6/8 | 0/8 | 1.3 |
| 1,000 | 2 | 0.50 | 2/2 | 2/2 | 0/2 | 4.9 |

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
| Informed | 798 | 0.62 | 3% | 0% |
| Carry | 578 | 0.51 | 1% | 0% |
| Passive | 763 | 0.50 | 0% | 0% |
| Momentum | 624 | 0.46 | 5% | 0% |
| Random | 782 | 0.44 | 3% | 0% |
| Gambler | 372 | 0.41 | 12% | 0% |

Skill shows: a bot that is right on direction 65% of the time beats a random bot by 0.12 to 0.24 in mean final percentile at every size but 60 players, where the edge was 0.07 over 30 sessions. Maximum-risk coin-flippers average below the median at every size (0.31 to 0.46) and draw the most drawdown stops. No bot drew a margin shortfall; see the open question above.

### Targets

| Target | Result |
|---|---|
| Bid-to-cover 2.2 to 2.8 | Met at every size (2.22 to 2.75) |
| Mean tail −0.5 to +1bp | Met at every size (+0.53 to +0.92) |
| False flags at most 0.5 per session | Met at every size (0 to 0.17; at 1,000 players, one flag in two sessions sits on the limit) |
| Planted mirror pairs caught at least 80% | Met (100%) |
| Planted copy pairs caught at least 80% | Met at every size but 300 (6 of 8, a small sample) |
| Planted auction rings caught at least 80% | Not met (0% to 27%) |
| Informed beats random by 0.1 or more | Met at every size but 60 (0.07) |
| Gamblers below the median | Met at every size |

The misses at 60, 300, and 1,000 players move from run to run with the code's random draws (an earlier run of the same harness met all three); they come from small samples rather than a systematic gap. The auction-ring miss is systematic.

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
