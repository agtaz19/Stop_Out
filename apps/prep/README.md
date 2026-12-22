# @stop-out/prep

The desk prep kit (spec: Desk prep kit). Players get it at least a week before a session.

- **One HTML file**, `dist/Stop_Out-Desk_Prep_Kit.html` (about 290 KB, fonts included). It opens from disk, an email attachment, or a USB stick, with no network and nothing to install, and prints to about 13 pages without the sandbox.
- **Contents:** the player rules sheet, the four fund cards, the glossary, seven worked examples, and the sandbox.
- **Same engine as the game.** Every number in the worked examples and the sandbox comes from `@stop-out/engine`, the code the session server runs, so the kit cannot disagree with the game. The rules sheet reads its penalty sizes and thresholds from the engine too.

```bash
pnpm --filter @stop-out/prep build
```

```bash
pnpm --filter @stop-out/prep check
```

`check` opens the built file in Chromium with the network off, runs a sandbox round, and fails on any console error, network request, missing font, or sideways scrolling at phone width. CI runs it and keeps the built file as the `desk-prep-kit` artifact.

## The sandbox

Pick a role, a size, and a practice window; set weights as on the phone (the margin bar and limit checks update live); optionally add a forecast range and a 10-year auction bid; then run the round. The result shows:

- P&L by instrument, trading cost, and the return against the benchmark;
- the margin call at the worst point of the window, and whether the collateral pool met it;
- the drawdown stop, blow-up, and, for banks, unrealized HTM losses, run chance, and the excess the bank would show if marked to market;
- the rank against a fixed field of 40 practice funds of every role and size, the round points, and the forecast's interval score and points.

The same sandbox runs on the command line:

```bash
pnpm --filter @stop-out/prep sandbox -- --role macro --window selloff --w10 3 --w2 0.3 --lower 6.4 --upper 7.0
```

```bash
pnpm --filter @stop-out/prep sandbox -- --help
```

```bash
pnpm --filter @stop-out/prep examples
```

## Practice windows

The spec reserves five real windows for practice (Jun to Dec 2004, Aug 2011, Nov 2016, Q4 2018, Q1 2021). They arrive with the data pipeline in phase 8. Until then each practice window is a fixed fictional draw of one market regime (calm, selloff, rally, stress, inflation scare, whipsaw), dated in 2101 like every fictional window, so none can hint at a game round.

## Worked examples

1. A bond through a round: carry, duration, convexity, and trading cost.
2. An auction clearing: non-competitive and competitive bids, proration at the stop-out, the tail.
3. Margin: a call met and a call missed, for a pension on repo and a macro fund with futures.
4. A bank's bonds through a selloff and a deposit run, booked AFS and HTM.
5. A pension's funded status when the 30-year yield moves.
6. Scoring: normalized excess to rank and points, the forecast interval score, and IR*.
7. Avoiding penalties: sizing to the margin bar, a team treasury, and trimming after gains.

The phase 6 exit criterion is a review of the glossary and the worked examples by a second person.
