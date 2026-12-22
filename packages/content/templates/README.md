# Writer templates

Templates for the text a facilitator or episode writer adds to a session plan: briefings, FOMC redlines, and debrief cards. Fill a copy for each round, then paste it into the round's **Briefing** or **Debrief** box in the plan editor (or the `briefing` and `debrief` fields of a plan file).

| File | Use |
| --- | --- |
| `Briefing-CPI.md` | A consumer price release |
| `Briefing-Payrolls.md` | An employment report |
| `Briefing-FOMC.md` | A rate decision, with the statement redlined against the prior one |
| `Briefing-Auction_preview.md` | A round with a 10-year auction |
| `Briefing-Custom.md` | Anything else: a fictional shock, a speech, a crisis headline |
| `Debrief-Card.md` | The note shown on the shared monitor after the round resolves |

## Markup

Briefings are plain text with four marks. Nothing else is interpreted, and HTML is shown as typed.

| Mark | Meaning |
| --- | --- |
| `## TEXT` | Kicker line: the release name, in small capitals |
| `# Text` | Title: the headline number or decision |
| `\| a \| b \|` | Table rows. The first row is the header; a `\|---\|` row is skipped; wrap a cell in `**` to bold it |
| `{-words-}` and `{+words+}` | Struck and inserted words, for redlines |

Every other non-empty line is a paragraph. The phone shows the same text at a smaller size, so keep tables to four columns.

## Rules for writers

1. **No dates, no names that date the episode.** Write "the Committee", "the Chair", "the Treasury". A month or year, a chair's name, or a famous phrase lets players look the episode up. The dates are revealed at the final.
2. **No yield levels.** Players trade a blinded curve: levels are shifted by a hidden amount each round, so a real level would contradict the screen and identify the episode. Changes are fine ("the 10-year rose 15bp on the day"); levels are not. Rate decisions are given as moves ("a 25bp cut"), and the target range only as "the range".
3. **Release values as printed.** Use the first-print values, not revisions: players should see what the market saw. Phase 8 checks every value against the original release.
4. **Consensus with every surprise.** Give the median forecast next to the actual, so players can judge the surprise, not the level.
5. **Short.** The briefing is on screen for 45 seconds in the standard preset. Aim for a kicker, a title, one table, and two short paragraphs. A debrief card is one plain paragraph of at most about 280 characters, shown on the monitor after the room's positioning.
6. **No advice.** A briefing reports; it does not say what the market will do. The analyst panel already gives the forecasters' view.

## FOMC redlines

A redline shows the new statement with deleted words struck and new words inserted, the way rate watchers read it. Save the prior and the new statement as plain text, one paragraph per block, then run:

```bash
pnpm --filter @stop-out/content redline -- prior_statement.txt new_statement.txt
```

The tool prints the new statement in the markup above, with a count of changed words. Paste it under the template's kicker and title, and remove dates and names from both statements first, so the redline does not show them.

## Checking a briefing

The plan editor previews a briefing exactly as the monitor shows it. The facilitator's preflight warns about rounds with no briefing.
